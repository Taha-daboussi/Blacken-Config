import { WebSocket } from "websocket";
import { exec, home, notify } from "herdr";
import { bounds, frame, framed, union } from "./geometry.js";

const boards = new Map();
export const boardOf = (url) => {
  if (!boards.has(url)) boards.set(url, new Board(url));
  return boards.get(url);
};

const newId = () => `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

class Board {
  constructor(url) {
    this.url = url;
    this.elements = new Map();
    this.pending = new Map();
    this.queue = [];
    this.undoStack = [];
    this.redoStack = [];
    this.selected = new Set();
    this.held = new Set();
    this.erased = new Set();
    this.editing = null;
    this.zoom = 1;
    this.pan = { x: 40, y: 40 };
    this.size = { width: 0, height: 0 };
    this.live = null;
    this.connected = false;
    this.fitted = false;
    this.wanted = null;
    this.listeners = new Set();
  }

  changed(what = "scene") { for (const fn of this.listeners) fn(what); }

  list() { return [...this.elements.values()]; }

  receive(message) {
    const accept = (el) => {
      if (this.pending.has(el.id)) return;
      if (message.type === "initial_elements") return this.elements.set(el.id, el);
      const known = this.elements.get(el.id);
      if (known && known.createdAt === el.createdAt && (el.version ?? 0) < (known.version ?? 0)) return;
      this.elements.set(el.id, el);
    };
    const drop = (id) => {
      if (this.pending.has(id)) return;
      this.elements.delete(id);
      this.selected.delete(id);
    };
    if (message.type === "initial_elements" || message.type === "elements_synced") {
      if (!message.elements) return this.reload();
      const ids = new Set(message.elements.map((el) => el.id));
      for (const id of [...this.elements.keys()]) if (!ids.has(id)) drop(id);
      message.elements.forEach((el) => accept(el));
      this.settle();
    } else if (message.type === "element_created" || message.type === "element_updated") accept(message.element);
    else if (message.type === "elements_batch_created") message.elements.forEach(accept);
    else if (message.type === "element_deleted") drop(message.elementId);
    else if (message.type === "canvas_cleared") for (const id of [...this.elements.keys()]) drop(id);
    else if (message.type === "set_viewport") return this.view(message);
    else return;
    this.changed();
  }

  async reload() {
    const body = await (await fetch(`${this.url}/api/elements`)).json();
    this.receive({ type: "initial_elements", elements: body.elements });
  }

  async view(message) {
    const ids = message.scrollToElementIds ?? (message.scrollToElementId ? [message.scrollToElementId] : null);
    if (ids || message.scrollToContent) this.fit(ids);
    const zoom = message.viewportZoomFactor && !ids ? null : message.zoom;
    if (zoom) this.zoom = zoom;
    if (message.offsetX !== undefined) this.pan = { ...this.pan, x: message.offsetX * this.zoom };
    if (message.offsetY !== undefined) this.pan = { ...this.pan, y: message.offsetY * this.zoom };
    this.changed();
    await this.request("POST", "/api/viewport/result", { requestId: message.requestId, success: true });
  }

  settle() {
    if (this.wanted) this.fit(this.wanted);
    if (!this.fitted && this.elements.size) this.fit();
  }

  fit(ids = null) {
    const plan = !!ids?.every((id) => id.startsWith("plan-"));
    const area = union(this.list().filter((el) => !ids || ids.includes(el.id)).map(plan ? framed : bounds));
    const height = this.size.height - (this.under ?? 0), width = this.size.width - (this.inset ?? 0);
    const ready = width > 0 && this.size.height > 0 && (!plan || !!area);
    if (ids) this.wanted = plan && !ready ? ids : null;
    if (!ready) return;
    if (!ids) this.wanted = null;
    this.fitted = true;
    if (plan) {
      const view = frame(area, width);
      this.zoom = view.zoom;
      this.pan = view.pan;
      return;
    }
    if (!area) { this.zoom = 1; this.pan = { x: 40, y: 40 }; return; }
    this.zoom = Math.max(0.1, Math.min(1, (width - 60) / Math.max(1, area.w), (height - 170) / Math.max(1, area.h)));
    this.pan = { x: width / 2 - (area.x + area.w / 2) * this.zoom, y: (height + 60) / 2 - (area.y + area.h / 2) * this.zoom };
  }

  async connect(cx) {
    let started = false;
    for (;;) {
      try {
        const socket = await WebSocket.connect(this.url.replace(/^http/, "ws"));
        this.socket = socket;
        this.connected = true;
        this.changed();
        for (;;) {
          const data = await socket.read();
          this.receive(JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data)));
        }
      } catch (error) {
        if (this.connected) console.log(`draw-board: connection ended: ${error}`);
        this.socket = null;
        this.connected = false;
        this.changed();
        if (!started) {
          started = true;
          const result = await exec(`${home()}/.local/bin/herdr-draw`, ["start"]);
          if (result.code !== 0) notify({ title: "The drawing board service does not start", body: result.stderr.trim().slice(0, 240), level: "error" });
        }
      }
      await cx.sleep(1000);
    }
  }

  async request(method, path, body) {
    const response = await fetch(this.url + path, {
      method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
    return result;
  }

  select(ids) {
    this.selected = new Set(ids);
    this.socket?.write(JSON.stringify({ type: "selection_updated", selectedElementIds: [...this.selected] }));
    this.changed("live");
  }

  write(cx, id, element) {
    const existed = this.elements.has(id);
    if (element) this.elements.set(id, element); else this.elements.delete(id);
    if (!element) this.selected.delete(id);
    this.pending.set(id, (this.pending.get(id) ?? 0) + 1);
    this.queue.push({ id, element, method: element ? (existed ? "PUT" : "POST") : "DELETE" });
    if (!this.draining) { this.draining = true; cx.spawn(() => this.drain()); }
  }

  async drain() {
    let failure = null;
    while (this.queue.length) {
      const { id, element, method } = this.queue.shift();
      let saved = null;
      try {
        saved = (await this.request(method, method === "POST" ? "/api/elements" : `/api/elements/${encodeURIComponent(id)}`, element)).element;
      } catch (error) { failure = error; }
      const left = this.pending.get(id) - 1;
      if (left) this.pending.set(id, left);
      else {
        this.pending.delete(id);
        if (saved && !this.held.has(id)) this.elements.set(id, saved);
      }
    }
    this.draining = false;
    if (failure) {
      notify({ title: "The drawing board did not save a change", body: String(failure.message ?? failure).slice(0, 240), level: "error" });
      await this.reload();
    }
    this.changed();
  }

  commit(cx, changes) {
    const step = [];
    for (const [id, after] of changes) {
      step.push({ id, before: this.elements.get(id) ?? null, after });
      this.write(cx, id, after);
    }
    if (step.length) { this.undoStack.push(step); this.redoStack = []; }
    this.changed();
  }

  travel(cx, from, to, side) {
    const step = from.pop();
    if (!step) return;
    to.push(step);
    for (const entry of side === "before" ? [...step].reverse() : step) {
      if (entry[side] || this.elements.has(entry.id)) this.write(cx, entry.id, entry[side]);
    }
    this.changed();
  }

  undo(cx) { this.travel(cx, this.undoStack, this.redoStack, "before"); }
  redo(cx) { this.travel(cx, this.redoStack, this.undoStack, "after"); }

  withParts(ids) {
    const out = new Set(ids);
    const groups = new Set([...ids].map((id) => this.elements.get(id)?.groupIds?.at(-1)).filter(Boolean));
    for (const el of this.elements.values()) {
      if (el.groupIds?.length && groups.has(el.groupIds.at(-1))) out.add(el.id);
    }
    for (const el of this.elements.values()) if (el.containerId && out.has(el.containerId)) out.add(el.id);
    return out;
  }

  copies(ids, offset) {
    const from = [...this.withParts(ids)].map((id) => this.elements.get(id)).filter(Boolean);
    const names = new Map(from.map((el) => [el.id, newId()])), groups = new Map();
    return from.map((el) => {
      const copy = { ...el, id: names.get(el.id), x: el.x + offset, y: el.y + offset };
      for (const key of ["createdAt", "updatedAt", "version", "index", "start", "end", "startBinding", "endBinding", "syncedAt"]) delete copy[key];
      copy.boundElements = el.boundElements?.filter((b) => names.has(b.id)).map((b) => ({ ...b, id: names.get(b.id) })) ?? null;
      if (el.containerId) copy.containerId = names.get(el.containerId) ?? null;
      copy.groupIds = (el.groupIds ?? []).map((g) => { if (!groups.has(g)) groups.set(g, newId()); return groups.get(g); });
      return copy;
    });
  }

  newId() { return newId(); }
}
