import { View, div, svg, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { props, settings, theme } from "herdr";
import { boardOf } from "./store.js";
import PlanPanel from "./plan/panel.js";
import { bounds, contains, hits, isFilled, isLinear, isPath, middleOf, pointsOf, rawBounds, resized, shapesOf, simplify, union } from "./geometry.js";

const DEFAULT_URL = "http://127.0.0.1:3777";
const TOOLS = [["select", "v", "1"], ["hand", "h"], ["rectangle", "r", "2"], ["diamond", "d", "3"], ["ellipse", "o", "4"], ["arrow", "a", "5"],
  ["line", "l", "6"], ["freedraw", "p", "7"], ["text", "t", "8"], ["eraser", "e", "0"]];
const STROKES = ["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00"];
const FILLS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99"];
const WIDTHS = [1, 2, 4];
const MONO = new Set([3, 8, "3", "8", "cascadia", "mono"]);
const LINE_HEIGHT = 1.25;

function channels(hex) {
  const h = hex.replace("#", ""), full = h.length < 6 ? [...h.slice(0, 3)].map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
}

const isDark = (hex) => {
  const [r, g, b] = channels(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b < 0.5;
};

const shades = new Map();
function shade(color, dark) {
  if (!dark || !/^#([0-9a-f]{3}|[0-9a-f]{6,8})$/i.test(color)) return color;
  if (!shades.has(color)) {
    const [r, g, b] = channels(color).map((v) => v * (1 - 0.93) + (1 - v) * 0.93);
    const turned = [-0.574 * r + 1.43 * g + 0.144 * b, 0.426 * r + 0.43 * g + 0.144 * b, 0.426 * r + 1.43 * g - 0.856 * b];
    shades.set(color, `#${turned.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("")}`);
  }
  return shades.get(color);
}

function build(builder, commands, k) {
  for (const [op, ...n] of commands) {
    if (op === "M") builder.move_to(n[0] * k, n[1] * k);
    else if (op === "L") builder.line_to(n[0] * k, n[1] * k);
    else if (op === "C") builder.cubic_bezier_to(n[4] * k, n[5] * k, n[0] * k, n[1] * k, n[2] * k, n[3] * k);
    else builder.close();
  }
  return builder.build();
}

const layer = (path, paint) => window.paint_path(path, paint).absolute().left(0).top(0).size_full();

function label(text, el, k, color, ground) {
  const size = (el.fontSize ?? 20) * k, [cx, cy] = middleOf(el), b = rawBounds(el);
  const width = Math.max(isPath(el) ? 220 : b.w, 40) * k, height = Math.max(isPath(el) ? 0 : b.h, size * 2);
  return v_flex().absolute().left(cx * k - width / 2).top(cy * k - height / 2).w(width).h(height).items_center().justify_center()
    .child(div().max_w(width).px(isPath(el) ? 4 : 0).when(isPath(el), (box) => box.bg(ground)).text_center().text_size(size).line_height(LINE_HEIGHT).text_color(color).child(text));
}

function draw(el, k, dark, ground, plain = false) {
  const color = shade(el.strokeColor ?? "#1e1e1e", dark), out = [];
  if (el.type === "text") {
    const size = (el.fontSize ?? 20) * k, wide = (el.width ?? 0) * k, spare = el.textAlign === "center" ? wide / 2 + 40 : 0, room = wide * 1.5 + 80;
    const lines = String(el.text ?? "").split("\n");
    out.push(v_flex().absolute().left(el.x * k - spare).top(el.y * k).w(spare ? wide + spare * 2 : room).when(spare > 0, (box) => box.items_center())
      .when(MONO.has(el.fontFamily), (box) => box.font_family("monospace")).text_size(size).line_height(LINE_HEIGHT).text_color(color)
      .children(lines.map((line) => div().h(size * LINE_HEIGHT).flex_none().whitespace_nowrap().child(line || " "))));
  } else {
    const width = Math.max(0.6, (el.strokeWidth ?? 2) * (el.type === "freedraw" ? 1.5 : 1) * k);
    for (const shape of shapesOf(el)) {
      if (shape.closed && isFilled(el)) {
        const fill = shade(el.backgroundColor, dark);
        const paint = !el.fillStyle || el.fillStyle === "solid" ? fill : Background.pattern_slash(fill, Math.max(1, 2 * k), Math.max(3, 7 * k));
        out.push(layer(build(PathBuilder.fill(), shape.commands, k), paint));
      }
      if (shape.filled) out.push(layer(build(PathBuilder.fill(), shape.commands, k), color));
      const pen = PathBuilder.stroke(width);
      if (!shape.head && el.strokeStyle === "dashed") pen.dash_array([8 * k, 8 * k]);
      if (!shape.head && el.strokeStyle === "dotted") pen.dash_array([Math.max(1, 2 * k), 6 * k]);
      out.push(layer(build(pen, shape.commands, k), color));
    }
    if (el.type === "image") out.push(label("image", { ...el, fontSize: 16 }, k, color, ground));
    const text = el.label?.text ?? el.text;
    if (text && !plain) out.push(label(text, el, k, color, ground));
  }
  return div().absolute().left(0).top(0).size_full().opacity((el.opacity ?? 100) / 100).children(out);
}

class Scene extends View {
  init(given) { this.board = boardOf(given.url); this.kept = given.held; }
  render() {
    const t = theme(), dark = isDark(t.background), { board } = this, all = board.list(), editing = board.editing;
    const named = new Set(all.map((el) => el.containerId).filter(Boolean));
    if (editing?.shape) named.add(editing.shape);
    return div().absolute().left(0).top(0).size_full()
      .children(all.filter((el) => board.held.has(el.id) === this.kept && editing?.hides !== el.id && !board.erased.has(el.id))
        .map((el) => draw(el, board.zoom, dark, t.background, named.has(el.id))));
  }
}

const HANDLE = 9;

class Live extends View {
  init(given, cx) {
    this.board = boardOf(given.url);
    this.moving = cx.new(Scene, { url: given.url, held: true });
    this.board.views = { ...this.board.views, moving: this.moving };
  }
  render() {
    const t = theme(), { board } = this, k = board.zoom, live = board.live ?? {}, dx = live.dx ?? 0, dy = live.dy ?? 0;
    const box = (b, pad) => div().absolute().left((b.x + dx) * k - pad).top((b.y + dy) * k - pad).w(b.w * k + pad * 2).h(b.h * k + pad * 2);
    const chosen = [...board.selected].map((id) => board.elements.get(id)).filter(Boolean);
    const area = !live.elements && union(chosen.map(bounds));
    return div().absolute().left(0).top(0).size_full()
      .child(div().absolute().left(dx * k).top(dy * k).size_full().child(this.moving))
      .children((live.elements ?? []).map((el) => draw(el, k, isDark(t.background), t.background)))
      .children(live.elements ? [] : chosen.map((el) => box(bounds(el), 4).border_1().border_color(t.accent).opacity(chosen.length > 1 ? 0.5 : 1)))
      .when(!!area && chosen.length > 1, (el) => el.child(box(area, 8).border_1().border_color(t.accent)))
      .children(live.dx === undefined ? handles(board).map((h) => div().absolute().left(h.x * k - HANDLE / 2).top(h.y * k - HANDLE / 2).w(HANDLE).h(HANDLE)
        .rounded(h.end === undefined ? 2 : HANDLE).bg(t.background).border_1().border_color(t.accent)) : [])
      .when(!!live.marquee, (el) => el.child(div().absolute().left(live.marquee.x * k).top(live.marquee.y * k).w(live.marquee.w * k).h(live.marquee.h * k)
        .border_1().border_color(t.accent).child(div().size_full().bg(t.accent).opacity(0.12))));
  }
}

function handles(board) {
  if (board.live) return [];
  const chosen = [...board.selected].map((id) => board.elements.get(id)).filter(Boolean);
  if (!chosen.length || chosen.some((el) => el.angle || el.locked)) return [];
  if (chosen.length === 1 && isLinear(chosen[0])) {
    const el = chosen[0], points = pointsOf(el);
    return [0, points.length - 1].map((end) => ({ end, x: el.x + points[end][0], y: el.y + points[end][1] }));
  }
  const b = union(chosen.map(bounds)), pad = (chosen.length > 1 ? 8 : 4) / board.zoom;
  return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([cx, cy]) => ({ cx, cy, x: b.x - pad + cx * (b.w + pad * 2), y: b.y - pad + cy * (b.h + pad * 2) }));
}

class Stage extends View {
  init(given, cx) {
    this.board = boardOf(given.url);
    this.scene = cx.new(Scene, { url: given.url, held: false });
    this.live = cx.new(Live, { url: given.url });
    this.board.views = { ...this.board.views, scene: this.scene, live: this.live };
  }
  render() {
    const { pan } = this.board;
    return div().absolute().left(pan.x).top(pan.y).size_full().child(this.scene).child(this.live);
  }
}


const KEYS = new Map(TOOLS.flatMap(([name, ...keys]) => keys.map((key) => [key, name])));
const SHAPES = new Set(["rectangle", "diamond", "ellipse"]);
const NUDGE = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
const box = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
const carry = (value, from, size, to, next) => to + (size ? ((value - from) / size) * next : value - from);
const measure = (text, size) => {
  const lines = text.split("\n");
  return { width: Math.max(...lines.map((line) => line.length), 1) * size * 0.56, height: lines.length * size * LINE_HEIGHT };
};

export default class DrawBoard extends View {
  init(_props, cx) {
    this.url = props()?.url ?? DEFAULT_URL;
    this.board = boardOf(this.url);
    this.tool = "select";
    this.style = { strokeColor: STROKES[0], backgroundColor: "transparent", strokeWidth: 2 };
    this.handle = cx.focus_handle();
    this.stage = cx.new(Stage, { url: this.url });
    this.panel = cx.new(PlanPanel, { url: this.url, dir: props()?.plans });
    this.cx = cx;
    this.board.listeners.clear();
    this.board.listeners.add((what) => this.redraw(what));
    cx.spawn((task) => this.board.connect(task));
  }

  redraw(what) {
    const { scene, moving, live } = this.board.views ?? {};
    const targets = what === "scene" ? [scene, moving, live, this.stage] : what === "live" ? [live] : [this.stage];
    for (const target of targets) if (target) this.cx.notify(target);
    if (what !== "pan") this.cx.notify(this.panel);
    if (what === "scene") this.cx.notify();
  }

  local(event) {
    const z = settings().zoom || 1, p = event.local_position ?? event.position;
    return [p.x / z, p.y / z];
  }

  world([x, y]) {
    const { pan, zoom } = this.board;
    return [(x - pan.x) / zoom, (y - pan.y) / zoom];
  }

  zoomAt([x, y], next) {
    const { board } = this, zoom = Math.max(0.1, Math.min(8, next)), [wx, wy] = this.world([x, y]);
    this.finishText();
    board.zoom = zoom;
    board.pan = { x: x - wx * zoom, y: y - wy * zoom };
    this.redraw("scene");
  }

  center() { return [this.board.size.width / 2, this.board.size.height / 2]; }

  topAt([x, y], keep = () => true) {
    const all = this.board.list().filter((el) => !el.locked && keep(el));
    for (let i = all.length - 1; i >= 0; i--) if (hits(all[i], x, y, 6 / this.board.zoom, true)) return all[i];
    return null;
  }

  pickTool(name) {
    this.finishText();
    this.tool = name;
    if (name !== "select") this.board.select([]);
    this.redraw("scene");
  }

  fresh(type, [x, y]) {
    return { id: this.board.newId(), type, x, y, width: 0, height: 0, ...this.style, fillStyle: "solid", roughness: 1, opacity: 100,
      ...(type === "rectangle" ? { roundness: { type: 3 } } : {}),
      ...(isLinear({ type }) || type === "freedraw" ? { points: [[0, 0]] } : {}),
      ...(type === "arrow" ? { endArrowhead: "arrow" } : {}) };
  }

  press(event, button) {
    this.handle.focus();
    if (this.drag) return;
    this.finishText();
    const { board } = this, screen = this.local(event), at = this.world(screen);
    if (button === "middle" || this.space || this.tool === "hand") {
      this.drag = { kind: "pan", button, screen, pan: board.pan };
      return;
    }
    const drag = (this.drag = { kind: this.tool, button, screen, at, shift: event.modifiers.shift });
    if (this.tool === "select") return this.pressSelect(event, drag);
    if (this.tool === "text") {
      this.drag = null;
      return this.editAt(at);
    }
    if (this.tool === "eraser") return this.erase(at);
    drag.element = this.fresh(this.tool, at);
    if (this.tool === "freedraw") drag.points = [[0, 0]];
    board.live = { elements: [drag.element] };
    this.redraw("live");
  }

  pressSelect(event, drag) {
    const { board } = this, { at } = drag, slack = 9 / board.zoom;
    if (event.click_count === 2) {
      this.drag = null;
      return this.editAt(at);
    }
    const handle = handles(board).find((h) => Math.abs(h.x - at[0]) <= slack && Math.abs(h.y - at[1]) <= slack);
    if (handle) {
      const ids = board.withParts(board.selected);
      drag.originals = [...ids].map((id) => board.elements.get(id));
      drag.handle = handle;
      drag.from = union([...board.selected].map((id) => bounds(board.elements.get(id))));
      drag.kind = handle.end === undefined ? "resize" : "endpoint";
      return;
    }
    const found = this.topAt(at), hit = found?.containerId ? board.elements.get(found.containerId) ?? found : found;
    if (!hit) {
      drag.kind = "marquee";
      drag.before = event.modifiers.shift ? [...board.selected] : [];
      if (!event.modifiers.shift) board.select([]);
      return;
    }
    if (event.modifiers.shift) {
      const next = new Set(board.selected);
      if (next.has(hit.id)) next.delete(hit.id); else next.add(hit.id);
      board.select(next);
    } else if (!board.selected.has(hit.id)) board.select([...board.withParts([hit.id])].filter((id) => !board.elements.get(id).containerId));
    drag.kind = "move";
  }

  hold(ids) {
    this.board.held = ids;
    const { scene, moving } = this.board.views;
    this.cx.notify(scene);
    this.cx.notify(moving);
  }

  move(event) {
    const { drag, board } = this;
    if (!drag) return;
    const screen = this.local(event), at = this.world(screen), dx = at[0] - (drag.at?.[0] ?? 0), dy = at[1] - (drag.at?.[1] ?? 0), shift = event.modifiers.shift;
    if (drag.kind === "pan") {
      board.pan = { x: drag.pan.x + screen[0] - drag.screen[0], y: drag.pan.y + screen[1] - drag.screen[1] };
      return this.redraw("pan");
    }
    if (drag.kind === "eraser") return this.erase(at);
    if (drag.kind === "freedraw") {
      const last = drag.points[drag.points.length - 1];
      if (Math.hypot(dx - last[0], dy - last[1]) * board.zoom < 1.5) return;
      drag.points.push([dx, dy]);
      drag.element.points = drag.points;
      return this.redraw("live");
    }
    if (!drag.moved && Math.hypot(screen[0] - drag.screen[0], screen[1] - drag.screen[1]) < 3) return;
    if (drag.kind === "marquee") {
      const area = box(drag.at, at), found = board.list().filter((el) => !el.locked && !el.containerId && contains(area, bounds(el))).map((el) => el.id);
      board.live = { marquee: area };
      const next = new Set([...drag.before, ...found]);
      if (next.size !== board.selected.size || [...next].some((id) => !board.selected.has(id))) board.select(next);
    } else if (drag.kind === "move") {
      if (!drag.moved) this.hold(board.withParts(board.selected));
      const lock = shift ? (Math.abs(dx) > Math.abs(dy) ? [1, 0] : [0, 1]) : [1, 1];
      board.live = { dx: dx * lock[0], dy: dy * lock[1] };
    } else if (drag.kind === "resize") {
      if (!drag.moved) this.hold(new Set(drag.originals.map((el) => el.id)));
      drag.changed = this.resize(drag, at, shift);
      board.live = { elements: drag.changed };
    } else if (drag.kind === "endpoint") {
      const el = drag.originals[0], points = pointsOf(el).map((p) => [...p]);
      if (!drag.moved) this.hold(new Set([el.id]));
      points[drag.handle.end] = [at[0] - el.x, at[1] - el.y];
      drag.changed = [this.rebase({ ...el, points })];
      board.live = { elements: drag.changed };
    } else if (isLinear(drag.element)) {
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12), length = Math.hypot(dx, dy);
      const end = shift ? [Math.cos(angle) * length, Math.sin(angle) * length] : [dx, dy];
      Object.assign(drag.element, { points: [[0, 0], end], width: Math.abs(end[0]), height: Math.abs(end[1]) });
    } else {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      const area = box(drag.at, shift ? [drag.at[0] + side * Math.sign(dx || 1), drag.at[1] + side * Math.sign(dy || 1)] : at);
      Object.assign(drag.element, { x: area.x, y: area.y, width: area.w, height: area.h });
    }
    drag.moved = true;
    this.redraw("live");
  }

  resize(drag, at, shift) {
    const { from, handle, originals } = drag, pad = this.board.selected.size > 1 ? 8 : 4, inset = pad / this.board.zoom;
    const corner = [at[0] + (handle.cx ? -inset : inset), at[1] + (handle.cy ? -inset : inset)];
    const fixed = [handle.cx ? from.x : from.x + from.w, handle.cy ? from.y : from.y + from.h], least = 4;
    let w = Math.max(least, (corner[0] - fixed[0]) * (handle.cx ? 1 : -1)), h = Math.max(least, (corner[1] - fixed[1]) * (handle.cy ? 1 : -1));
    if (!from.w) w = 0;
    if (!from.h) h = 0;
    if ((shift || originals.some((el) => el.type === "text" && !el.containerId)) && from.w && from.h) {
      const scale = Math.max(w / from.w, h / from.h);
      w = from.w * scale;
      h = from.h * scale;
    }
    const to = { x: handle.cx ? fixed[0] : fixed[0] - w, y: handle.cy ? fixed[1] : fixed[1] - h, w, h };
    return originals.map((el) => {
      if (!el.containerId) return resized(el, from, to);
      const cx = el.x + el.width / 2, cy = el.y + el.height / 2;
      return { ...el, x: carry(cx, from.x, from.w, to.x, to.w) - el.width / 2, y: carry(cy, from.y, from.h, to.y, to.h) - el.height / 2 };
    });
  }

  rebase(el) {
    const points = pointsOf(el), [ox, oy] = points[0], moved = points.map(([x, y]) => [x - ox, y - oy]);
    const size = rawBounds({ ...el, points: moved });
    return { ...el, x: el.x + ox, y: el.y + oy, points: moved, width: size.w, height: size.h };
  }

  bind(el) {
    const points = pointsOf(el), ends = [points[0], points[points.length - 1]].map(([x, y]) => [el.x + x, el.y + y]);
    const [start, end] = ends.map((p) => this.topAt(p, (other) => SHAPES.has(other.type)));
    const next = { ...el };
    for (const key of ["start", "end"]) delete next[key];
    if (start && end && start !== end && points.length === 2) Object.assign(next, { start: { id: start.id }, end: { id: end.id }, startBinding: null, endBinding: null });
    else {
      const to = (shape) => (shape && start !== end ? { elementId: shape.id, focus: 0, gap: 4 } : null);
      Object.assign(next, { startBinding: to(start), endBinding: to(end) });
    }
    return next;
  }

  follow(changes) {
    const { board } = this;
    for (const el of board.elements.values()) {
      if (!isLinear(el) || el.start || el.end || changes.has(el.id)) continue;
      const points = pointsOf(el).map((p) => [...p]);
      let touched = false;
      for (const [binding, i] of [[el.startBinding, 0], [el.endBinding, points.length - 1]]) {
        const after = changes.get(binding?.elementId), before = board.elements.get(binding?.elementId);
        if (!after || !before) continue;
        points[i] = [carry(el.x + points[i][0], before.x, before.width, after.x, after.width) - el.x, carry(el.y + points[i][1], before.y, before.height, after.y, after.height) - el.y];
        touched = true;
      }
      if (touched) changes.set(el.id, this.rebase({ ...el, points }));
    }
    return changes;
  }

  release(event, button) {
    const { drag, board, cx } = this;
    if (!drag || drag.button !== button) return;
    this.move(event);
    this.drag = null;
    const { dx, dy } = board.live ?? {};
    const held = board.held;
    board.live = null;
    board.held = new Set();
    if (drag.kind === "pan") return;
    if (drag.kind === "eraser") {
      const ids = board.withParts(board.erased);
      board.erased = new Set();
      return board.commit(cx, new Map([...ids].map((id) => [id, null])));
    }
    if (drag.kind === "move" && drag.moved) {
      return board.commit(cx, this.follow(new Map([...held].filter((id) => board.elements.has(id)).map((id) => {
        const el = board.elements.get(id);
        return [id, { ...el, x: el.x + dx, y: el.y + dy }];
      }))));
    }
    if (drag.kind === "resize" && drag.changed) return board.commit(cx, this.follow(new Map(drag.changed.map((el) => [el.id, el]))));
    if (drag.kind === "endpoint" && drag.changed) {
      const old = drag.originals[0], next = drag.changed[0];
      if (old.type !== "arrow") return board.commit(cx, new Map([[old.id, next]]));
      const bound = this.bind(next);
      if (!old.start && !old.end) return board.commit(cx, new Map([[old.id, bound]]));
      const copy = { ...bound, id: board.newId() };
      board.commit(cx, new Map([[old.id, null], [copy.id, copy]]));
      return board.select([copy.id]);
    }
    if (drag.element) {
      let el = drag.element;
      if (el.type === "freedraw") {
        const points = simplify(drag.points, 0.6 / board.zoom), size = rawBounds({ ...el, points });
        el = { ...el, points: points.length > 1 ? points : [[0, 0], [0.1, 0.1]], width: size.w, height: size.h };
      } else if (!drag.moved) return board.changed();
      if (el.type === "arrow") el = this.bind(el);
      board.commit(cx, new Map([[el.id, el]]));
      if (el.type !== "freedraw") {
        this.tool = "select";
        board.select([el.id]);
      }
    }
    board.changed();
  }

  erase(at) {
    const hit = this.topAt(at, (el) => !this.board.erased.has(el.id));
    if (!hit) return;
    this.board.erased.add(hit.id);
    this.redraw("scene");
  }

  editAt(at) {
    const { board } = this, hit = this.topAt(at);
    if (hit?.type === "text") return this.startText({ element: hit, hides: hit.id, x: hit.x, y: hit.y, size: hit.fontSize ?? 20, text: hit.text ?? "" });
    if (hit && !["freedraw", "image"].includes(hit.type)) {
      const inner = board.list().find((el) => el.containerId === hit.id);
      if (inner) return this.startText({ element: inner, hides: inner.id, x: inner.x, y: inner.y, size: inner.fontSize ?? 20, text: inner.text ?? "" });
      const [x, y] = middleOf(hit), size = hit.fontSize ?? 20;
      return this.startText({ label: hit, shape: hit.id, x: x - 80, y: y - size, size, text: hit.label?.text ?? "" });
    }
    this.startText({ x: at[0], y: at[1] - 12, size: 20, text: "" });
  }

  startText(editing) {
    const state = TextareaState.new({ value: editing.text, rows: 1 });
    state.set_auto_grow(1, 12);
    this.board.select([]);
    this.board.editing = { ...editing, state };
    this.cx.timer.after(0, () => { if (this.board.editing?.state === state) state.focus(); });
    this.redraw("scene");
  }

  finishText() {
    const { board, cx } = this, editing = board.editing;
    if (!editing) return;
    board.editing = null;
    const text = editing.state.value().trimEnd();
    editing.state.release();
    this.handle.focus();
    if (this.tool === "text") this.tool = "select";
    if (text !== editing.text) {
      const size = measure(text, editing.size), { element, label } = editing;
      if (label) {
        const now = board.elements.get(label.id);
        if (now) board.commit(cx, new Map([[label.id, { ...now, label: { text } }]]));
      } else if (element) {
        const now = board.elements.get(element.id);
        const shift = now && now.textAlign === "center" ? (now.width - size.width) / 2 : 0;
        if (now) board.commit(cx, new Map([[element.id, text ? { ...now, ...size, x: now.x + shift, text, originalText: text } : null]]));
      } else {
        const el = { id: board.newId(), type: "text", x: editing.x, y: editing.y, ...size, text, originalText: text, fontSize: editing.size, fontFamily: 2,
          textAlign: "left", verticalAlign: "top", strokeColor: this.style.strokeColor, backgroundColor: "transparent", opacity: 100 };
        board.commit(cx, new Map([[el.id, el]]));
        board.select([el.id]);
      }
    }
    this.redraw("scene");
  }

  remove() {
    const { board, cx } = this;
    board.commit(cx, new Map([...board.withParts(board.selected)].map((id) => [id, null])));
    board.select([]);
  }

  restyle(change) {
    const { board, cx } = this;
    Object.assign(this.style, change);
    const ids = change.strokeColor ? board.withParts(board.selected) : board.selected;
    if (ids.size) board.commit(cx, new Map([...ids].map((id) => [id, { ...board.elements.get(id), ...change }])));
    this.redraw("scene");
  }

  key(event, cx) {
    const { board } = this;
    if (board.editing) {
      if (event.key !== "escape") return;
      cx.stop_propagation();
      return this.finishText();
    }
    if (board.typing) return;
    const { control, platform, shift, alt } = event.modifiers, command = control || platform, { key } = event;
    if (alt) return;
    if (command) {
      if (key === "z") board.undo(cx);
      else if (key === "y") board.redo(cx);
      else if (key === "a") board.select(board.list().filter((el) => !el.locked && !el.containerId).map((el) => el.id));
      else if (key === "d" && board.selected.size) {
        const copies = board.copies(board.selected, 16);
        board.commit(cx, new Map(copies.map((el) => [el.id, el])));
        board.select(copies.filter((el) => !el.containerId).map((el) => el.id));
      }
      else return;
    } else if (key === "space") this.space = true;
    else if (key === "escape") {
      if (!this.drag && !board.selected.size && this.tool === "select") return;
      this.drag = null;
      board.live = null;
      board.erased = new Set();
      board.held = new Set();
      board.select([]);
      this.pickTool("select");
    } else if ((key === "delete" || key === "backspace") && board.selected.size) this.remove();
    else if (NUDGE[key] && board.selected.size) {
      const step = shift ? 10 : 1, [x, y] = NUDGE[key];
      board.commit(cx, this.follow(new Map([...board.withParts(board.selected)].map((id) => {
        const el = board.elements.get(id);
        return [id, { ...el, x: el.x + x * step, y: el.y + y * step }];
      }))));
    } else if (!shift && !event.is_held && KEYS.has(key)) this.pickTool(KEYS.get(key));
    else return;
    cx.stop_propagation();
  }

  wheel(event, cx) {
    const { board } = this, z = settings().zoom || 1;
    cx.stop_propagation();
    if (event.modifiers.control || event.modifiers.platform) return this.zoomAt(this.local(event), board.zoom * Math.exp((event.delta.y / z) * 0.0025));
    const dx = event.modifiers.shift && !event.delta.x ? event.delta.y : event.delta.x, dy = event.modifiers.shift && !event.delta.x ? 0 : event.delta.y;
    board.pan = { x: board.pan.x + dx / z, y: board.pan.y + dy / z };
    this.redraw("pan");
    if (board.editing) this.cx.notify();
  }

  button(t, id, icon, tip, active, act, enabled = true) {
    return h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(6).tooltip(tip).opacity(enabled ? 1 : 0.35)
      .when(active, (el) => el.bg(t.selected)).when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { act(cx); this.handle.focus(); }))
      .child(svg(`mods/draw-board/icons/${icon}.svg`).size(16).text_color(active ? t.foreground : t.muted));
  }

  swatch(t, id, tip, active, act, content) {
    return h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(6).border_1().border_color(active ? t.accent : t.popover).cursor_pointer()
      .tooltip(tip).on_click(() => { act(); this.handle.focus(); }).child(content);
  }

  bar(t) {
    return h_flex().flex_none().max_w_full().flex_wrap().justify_center().p(3).gap(2).items_center().rounded(9).bg(t.popover).border_1().border_color(t.border).cursor_default()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_down("middle", (_e, cx) => cx.stop_propagation());
  }

  render() {
    const t = theme(), dark = isDark(t.background), { board, style } = this, editing = board.editing;
    const split = () => div().w(1).h(16).mx(3).bg(t.border);
    const tools = this.bar(t).children(TOOLS.map(([name, ...keys]) => this.button(t, `tool-${name}`, name,
      `${name === "freedraw" ? "Pen" : name[0].toUpperCase() + name.slice(1)} (${keys.join(" or ").toUpperCase()})`, this.tool === name, () => this.pickTool(name))));
    const looks = this.bar(t)
      .children(STROKES.map((c, i) => this.swatch(t, `stroke-${i}`, "Line color", style.strokeColor === c, () => this.restyle({ strokeColor: c }), div().size(12).rounded(6).bg(shade(c, dark)))))
      .child(split())
      .children(FILLS.map((c, i) => this.swatch(t, `fill-${i}`, i ? "Fill color" : "No fill", style.backgroundColor === c, () => this.restyle({ backgroundColor: c }),
        div().size(12).rounded(3).border_1().border_color(t.muted).when(i > 0, (el) => el.bg(shade(c, dark))))))
      .child(split())
      .children(WIDTHS.map((w) => this.swatch(t, `width-${w}`, `Line width ${w}`, style.strokeWidth === w, () => this.restyle({ strokeWidth: w }), div().w(12).h(w).bg(t.foreground))));
    const view = this.bar(t)
      .child(this.button(t, "undo", "undo", "Undo (Ctrl+Z)", false, (cx) => board.undo(cx), board.undoStack.length > 0))
      .child(this.button(t, "redo", "redo", "Redo (Ctrl+Y)", false, (cx) => board.redo(cx), board.redoStack.length > 0))
      .child(split())
      .child(this.button(t, "fit", "fit", "Show the full drawing", false, () => { board.fit(); this.redraw("scene"); }))
      .child(h_flex().id("zoom").h(28).px(6).items_center().rounded(6).text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Zoom to 100%. Ctrl+wheel zooms.")
        .on_click(() => this.zoomAt(this.center(), 1)).child(`${Math.round(board.zoom * 100)}%`));
    return div().id("draw-board").relative().size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).track_focus(this.handle)
      .on_size_change((size) => {
        board.size = size;
        const { fitted, wanted } = board;
        board.settle();
        if (board.fitted !== fitted || board.wanted !== wanted) this.redraw("scene");
        else this.cx.notify(this.panel);
      })
      .on_key_down((e, cx) => this.key(e, cx))
      .on_key_up((e) => { if (e.key === "space") this.space = false; })
      .child(div().id("draw-surface").absolute().left(0).top(0).size_full().overflow_hidden()
        .when(this.tool === "hand", (el) => el.cursor_grab()).when(this.tool === "text", (el) => el.cursor_text())
        .when(!["hand", "text", "select"].includes(this.tool), (el) => el.cursor_crosshair())
        .on_mouse_down("left", (e) => this.press(e, "left")).on_mouse_down("middle", (e) => this.press(e, "middle"))
        .on_window_mouse_move((e) => this.move(e))
        .on_window_mouse_up("left", (e) => this.release(e, "left")).on_window_mouse_up("middle", (e) => this.release(e, "middle"))
        .on_scroll_wheel((e, cx) => this.wheel(e, cx))
        .on_pinch((e) => this.zoomAt(this.local(e), board.zoom * (1 + e.delta)))
        .child(this.stage))
      .when(!!editing, (el) => el.child(div().id("draw-text").absolute().left(board.pan.x + editing.x * board.zoom - 6).top(board.pan.y + editing.y * board.zoom - 4)
        .w(Math.max(200, (editing.element?.width ?? 0) * board.zoom + 40)).rounded(6).bg(t.popover).border_1().border_color(t.accent)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(editing.state).text_size(Math.max(10, editing.size * board.zoom)).line_height(LINE_HEIGHT))))
      .child(v_flex().absolute().left(0).top(8).w_full().px(8).items_center().gap(6).child(tools).child(looks))
      .child(div().absolute().left(8).bottom(8).child(view))
      .child(this.panel)
      .when(!board.connected, (el) => el.child(h_flex().absolute().left(8).bottom(50).h(28).px(10).items_center().rounded(8).bg(t.popover).border_1().border_color(t.border)
        .text_size(11).text_color(t.muted).child("Connecting to the board…")));
  }
}
