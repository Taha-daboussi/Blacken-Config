import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { appHome, checking, exec, home, notify, theme, window } from "herdr";
import * as fs from "fs/promises";
import { boardOf } from "../store.js";

const WIDTH = 300;
const NARROW = 800;

export default class PlanPanel extends View {
  init(given, cx) {
    this.url = given.url;
    this.custom = given.dir ?? null;
    this.dir = given.dir ?? `${home()}/.local/share/herdr-draw/plans`;
    this.board = boardOf(given.url);
    this.plans = [];
    this.seen = "";
    this.current = null;
    this.folded = false;
    this.busy = false;
    this.input = InputState.new({ placeholder: "Comment, then Enter" });
    this.input.on("submit", (_e, cx) => this.comment(cx));
    this.input.on("focus", () => { this.board.typing = true; });
    this.input.on("blur", () => { this.board.typing = false; });
    if (checking()) return;
    cx.spawn((task) => this.load(task));
    cx.timer.every(1500, (tick) => { if (window()?.visible !== false) tick.spawn((task) => this.load(task)); });
  }

  async load(cx) {
    const names = await fs.exists(this.dir) ? await fs.readdir(this.dir) : [];
    const found = [];
    for (const name of names) {
      const file = `${this.dir}/${name}/state.json`;
      if (!await fs.exists(file)) continue;
      try {
        const state = JSON.parse(await fs.readFile(file, "utf8"));
        if (state.status === "review" || state.status === "sent") found.push(state);
      } catch (error) {
        console.log(`draw-board: cannot read plan ${name}: ${error}`);
      }
    }
    found.sort((a, b) => a.id.localeCompare(b.id));
    const seen = JSON.stringify(found);
    if (seen === this.seen) return;
    const fresh = found.filter((p) => !this.plans.some((q) => q.id === p.id && q.version === p.version))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    if (fresh) {
      if (!found.some((p) => p.id === this.current && p.status === "review")) this.current = fresh.id;
      this.folded = false;
    }
    this.seen = seen;
    this.plans = found;
    this.reserve();
    if (fresh?.status === "review") {
      this.board.fit(Object.keys(fresh.targets));
      this.board.changed();
    }
    cx.notify();
  }

  sheet() { return Math.max(220, Math.round(this.board.size.height * 0.45)); }

  reserve() {
    const open = this.plans.length > 0 && !this.folded, low = this.board.size.width < NARROW;
    this.board.inset = open && !low ? WIDTH + 16 : 0;
    this.board.under = open && low ? this.sheet() + 50 : 0;
    return low;
  }

  index() { return Math.max(0, this.plans.findIndex((p) => p.id === this.current)); }

  plan() { return this.plans[this.index()] ?? null; }

  next(cx) {
    this.current = this.plans[(this.index() + 1) % this.plans.length].id;
    this.board.fit(Object.keys(this.plan().targets));
    this.board.changed();
    cx.notify();
  }

  target(plan) {
    const chosen = [...this.board.selected].map((id) => this.board.elements.get(id)).filter(Boolean);
    for (const el of chosen) {
      const id = plan.targets[el.id] ? el.id : el.containerId;
      if (plan.targets[id]) return { id, name: plan.targets[id].name };
    }
    return null;
  }

  act(cx, args, done) {
    if (this.busy) return;
    const plan = this.plan();
    if (!plan) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (task) => {
      const flags = ["--plan", plan.id, "--version", String(plan.version), "--url", this.url, ...(this.custom ? ["--dir", this.custom] : [])];
      try {
        const result = await exec("node", [`${appHome()}/mods/draw-board/plan/cli.mjs`, ...flags, ...args], { timeout: 600000 });
        if (result.code !== 0) notify({ title: "Plan review", body: result.stderr.trim().slice(0, 400), level: "error" });
        else done?.();
      } catch (error) {
        notify({ title: "Plan review", body: String(error.message ?? error).slice(0, 400), level: "error" });
      }
      this.busy = false;
      await this.load(task);
      task.notify();
    });
  }

  comment(cx) {
    const plan = this.plan(), text = this.input.value().trim();
    if (!plan || !text) return;
    const target = this.target(plan);
    this.act(cx, ["comment", ...(target ? ["--target", target.id] : []), "--", text], () => this.input.set_value(""));
  }

  chip(t, id, text, active, act, solid = false) {
    return h_flex().id(id).px(9).py(4).rounded(7).border_1().cursor_pointer()
      .max_w_full().min_w_0()
      .border_color(active || solid ? t.accent : t.border)
      .bg(solid ? t.solid : active ? t.selected : t.popover)
      .text_color(solid ? t.solid_foreground : t.foreground)
      .opacity(this.busy ? 0.5 : 1).hover((s) => s.opacity(0.85)).on_click((_e, cx) => act(cx)).child(div().min_w_0().child(text));
  }

  body(t, plan) {
    const head = (text) => div().pt(8).text_size(11).text_color(t.muted).font_semibold().child(text);
    const target = this.target(plan), sent = plan.status === "sent";
    const decisions = plan.plan.decisions ?? [];
    return v_flex().gap(6)
      .child(div().font_semibold().text_size(13).child(plan.title))
      .child(div().text_size(11).text_color(sent ? t.muted : t.accent).child(`v${plan.version} · ${sent ? "sent, the agent works on it" : "waits for your review"}`))
      .when(plan.changes.removed.length > 0, (el) => el.child(head("REMOVED"))
        .children(plan.changes.removed.map((name) => div().text_color(t.muted).child(name))))
      .when(decisions.length > 0, (el) => el.child(head("DECISIONS"))
        .children(decisions.map((d) => v_flex().gap(4).child(div().child(d.question))
          .child(h_flex().flex_wrap().gap(4).children(d.options.map((option, i) =>
            this.chip(t, `d-${d.id}-${i}`, option, plan.answers[d.id] === option, (cx) => { if (!sent) this.act(cx, ["answer", "--", d.id, option]); })))))))
      .when(plan.comments.length > 0, (el) => el.child(head("COMMENTS"))
        .children(plan.comments.map((c, i) => h_flex().gap(6).items_start()
          .child(v_flex().flex_1().min_w(0).child(div().text_size(10).text_color(t.muted).child(c.name ?? "whole plan")).child(div().child(c.text)))
          .when(!sent, (row) => row.child(div().id(`drop-${i}`).px(4).cursor_pointer().text_color(t.muted).tooltip("Remove")
            .on_click((_e, cx) => this.act(cx, ["uncomment", String(i + 1)])).child("×"))))))
      .when(!sent, (el) => el.child(head(target ? `ON ${target.name.toUpperCase()}` : "ON THE WHOLE PLAN (select a shape to target it)"))
        .child(Input.new(this.input).h(30).px(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground))
        .child(h_flex().pt(6).gap(6).flex_wrap()
          .child(this.chip(t, "send", `Send review${plan.comments.length ? ` (${plan.comments.length})` : ""}`, false, (cx) => this.act(cx, ["send"]), true))
          .child(this.chip(t, "approve", "Approve plan", false, (cx) => this.act(cx, ["approve"])))));
  }

  render() {
    const t = theme(), plan = this.plan();
    if (!plan || this.folded || plan.status !== "review") this.board.typing = false;
    if (!plan) return div();
    const low = this.reserve();
    const toggle = () => { this.folded = !this.folded; this.reserve(); };
    const stop = (_e, cx) => cx.stop_propagation();
    const tall = low ? this.sheet() - 40 : Math.max(160, this.board.size.height - 160);
    return v_flex().id("plan-review").absolute().right(8).p(10).gap(4).rounded(10)
      .when(!low, (el) => el.top(92).w(this.folded ? 130 : WIDTH))
      .when(low && this.folded, (el) => el.bottom(8).w(112))
      .when(low && !this.folded, (el) => el.left(8).bottom(50))
      .bg(t.popover).border_1().border_color(t.border).text_size(12).text_color(t.foreground).cursor_default()
      .on_mouse_down("left", stop).on_mouse_down("middle", stop).on_scroll_wheel(stop)
      .child(h_flex().items_center().gap(6)
        .child(div().flex_1().text_size(11).text_color(t.muted).child("PLAN"))
        .when(this.plans.length > 1, (el) => el.child(div().id("plan-next").cursor_pointer().text_color(t.muted).tooltip("Next plan")
          .on_click((_e, cx) => this.next(cx)).child(`${this.index() + 1} of ${this.plans.length} ›`)))
        .child(div().id("plan-close").px(4).cursor_pointer().text_color(t.muted).tooltip("Close this plan and tell the agent. The drawing stays on the board.")
          .on_click((_e, cx) => this.act(cx, ["close"])).child("×"))
        .child(div().id("plan-fold").px(4).cursor_pointer().text_color(t.muted).tooltip(this.folded ? "Show the review" : "Hide the review")
          .on_click((_e, cx) => { toggle(); cx.notify(); }).child(this.folded ? "▸" : "▾")))
      .when(!this.folded, (el) => el.child(div().id("plan-body").max_h(tall).overflow_y_scroll().child(this.body(t, plan))));
  }
}
