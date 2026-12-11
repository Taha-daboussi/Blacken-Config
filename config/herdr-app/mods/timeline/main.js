import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, Scrollbar } from "gpui-base";
import { terminals, focused, exec, theme, settings, window, layout, props, appHome, checking, openOverlay, closeOverlay, nextCommand } from "herdr";

const MOD = "mods/timeline";
const icon = (name) => `${MOD}/${name}.svg`;
const helper = () => `${appHome()}/${MOD}/timeline.py`;
const MIN = 60000, QUARTER = 15 * MIN, DAY = 86400000;
const SCALES = [0.85, 1, 1.15, 1.3];
const RAIL = 18;
const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CLEAR = "#00000000";

const pad = (n) => String(n).padStart(2, "0");
const local = (ms, off) => new Date(ms + off);
const clock = (ms, off) => { const d = local(ms, off); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const dayOf = (ms, off) => Math.floor((ms + off) / DAY);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const one = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const tint = (color, alpha) => (typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color + alpha : color);

function dayLabel(ms, now, off) {
  const gap = dayOf(now, off) - dayOf(ms, off);
  if (gap === 0) return "Today";
  if (gap === 1) return "Yesterday";
  const d = local(ms, off);
  return `${WEEK[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
}

function span(ms) {
  const minutes = Math.max(1, Math.round(ms / MIN));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  const days = Math.floor(hours / 24), left = hours % 24;
  return left ? `${days}d ${left}h` : `${days}d`;
}

const holds = (node) => Boolean(node) && (node.content?.mod === "timeline" || (node.children ?? []).some(holds));
const visible = (node) => {
  if (!node || node.hidden) return false;
  if (node.content?.mod === "timeline") return true;
  const kids = node.children ?? [];
  if (node.type === "stack") return visible(kids.find((kid) => kid.id === node.active) ?? kids[0]);
  return kids.some(visible);
};

const slim = (shot) => ({ src: shot.src, key: shot.key, t: shot.t, title: shot.title, w: shot.w, h: shot.h });

function partner(shot, shots) {
  const side = /\bafter\b/i.test(shot.title) ? "after" : /\bbefore\b/i.test(shot.title) ? "before" : null;
  const base = (title) => title.replace(/\b(before|after)\b/gi, "").replace(/\s+/g, " ").trim().toLowerCase();
  if (side) {
    const other = side === "after" ? /\bbefore\b/i : /\bafter\b/i;
    const twins = shots.filter((s) => s.key !== shot.key && other.test(s.title) && base(s.title) === base(shot.title));
    twins.sort((a, b) => Math.abs(a.t - shot.t) - Math.abs(b.t - shot.t));
    if (twins[0]) return twins[0];
  }
  const older = shots.filter((s) => s.t < shot.t);
  return older.length ? older[older.length - 1] : null;
}

export default class Timeline extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.size = { width: 368, height: 760 };
    const compare = props()?.compare;
    if (compare) { this.startCompare(compare, cx); return; }
    const saved = Number(localStorage.getItem("scale"));
    this.scale = SCALES.includes(saved) ? saved : 1;
    this.tab = "timeline"; this.expanded = new Set(); this.limit = 400; this.data = null; this.want = null; this.loaded = null;
    this.lastLoad = 0; this.dirty = true; this.busy = {}; this.tried = {}; this.cardError = {}; this.linksOpen = false; this.picked = null;
    cx.timer.every(3000, (cx) => this.tick(cx));
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        this.command(await nextCommand());
        cx.notify();
      }
    });
  }

  command(name) {
    if (name === "turns") this.tab = "timeline";
    else if (name === "shots" || name === "agent") this.tab = name;
    else if (name === "compare") {
      const shots = this.data?.ok ? this.data.shots : [];
      const last = shots[shots.length - 1];
      if (last) this.open(last, partner(last, shots), this.data.off ?? 0);
    }
  }

  target() {
    const address = focused()?.terminal ?? null;
    if (address) this.address = address;
    const term = this.address ? terminals().find((item) => item.address === this.address) : null;
    const labels = term?.labels ?? {};
    return {
      address: this.address ?? null, term, remote: Boolean(this.address?.includes("/")), agent: labels["revive.agent"] ?? null,
      session: labels["revive.session"] ?? null, cwd: labels["revive.cwd"] || term?.foreground?.cwd || term?.cwd || "",
      status: typeof term?.status === "string" ? term.status : term?.status?.state ?? null,
    };
  }

  usable(target) {
    return Boolean(target.session) && !target.remote && target.agent === "claude";
  }

  shown() {
    if (window()?.visible === false) return false;
    const root = layout();
    if (!root) return false;
    return holds(root) ? visible(root) : true;
  }

  load(cx, target) {
    if (checking() || !this.usable(target)) return;
    if (this.loading) { this.dirty = true; return; }
    this.loading = true; this.lastLoad = Date.now();
    const key = target.session, limit = this.limit;
    cx.spawn(async (cx) => {
      let data;
      try {
        const result = await exec("python3", ["-I", helper(), "scan", key, target.cwd, String(limit)], { timeout: 60000 });
        data = result.stdout ? JSON.parse(result.stdout) : { ok: false, error: one(result.stderr) || `timeline.py exited ${result.code}` };
      } catch (error) { data = { ok: false, error: String(error) }; }
      this.loading = false;
      if (this.want === key) { this.data = data; this.loaded = key; }
      cx.notify();
    });
  }

  summarize(cx, target, force) {
    const data = this.data, key = target.session, now = Date.now();
    if (checking() || !data?.ok || this.loaded !== key || !data.prompts || this.busy[key]) return false;
    if (!force) {
      if (data.card && data.prompts - (data.card.prompts ?? 0) < 3) return false;
      if (now - (this.tried[key] ?? 0) < 120000) return false;
    }
    this.busy[key] = true; this.tried[key] = now; delete this.cardError[key];
    cx.spawn(async (cx) => {
      let out;
      try {
        const result = await exec("python3", ["-I", helper(), "summarize", key, target.cwd], { timeout: 150000 });
        out = result.stdout ? JSON.parse(result.stdout) : { ok: false, error: one(result.stderr) || `timeline.py exited ${result.code}` };
      } catch (error) { out = { ok: false, error: String(error) }; }
      delete this.busy[key];
      if (out.ok) { if (this.data && this.loaded === key) this.data.card = out.card; }
      else if (!out.busy) this.cardError[key] = out.error;
      cx.notify();
    });
    return true;
  }

  tick(cx) {
    if (this.cmp || !this.shown()) return;
    const target = this.target(), now = Date.now();
    if (!this.usable(target)) return;
    const stale = now - this.lastLoad;
    if (this.dirty || (target.status === "working" && stale > 15000) || stale > 60000) {
      if (!this.loading) { this.dirty = false; this.load(cx, target); }
    } else if (now - (this.clockAt ?? 0) > 30000) { this.clockAt = now; cx.notify(); }
    if (this.summarize(cx, target, false)) cx.notify();
  }

  zoomBy(step, cx) {
    const index = clamp(SCALES.indexOf(this.scale) + step, 0, SCALES.length - 1);
    this.scale = SCALES[index];
    localStorage.setItem("scale", String(this.scale));
    cx.notify();
  }

  open(a, b, off) {
    const zoom = settings().zoom || 1;
    const width = 1180, height = clamp(Math.round(this.size.height / zoom) + 40, 520, 860);
    const pair = b ? (a.t <= b.t ? [a, b] : [b, a]) : [a, null];
    openOverlay({ mod: "timeline", kind: "dialog", width, height, props: { compare: { a: slim(pair[0]), b: pair[1] ? slim(pair[1]) : null, off, box: { width, height } } } });
  }

  header(t, target) {
    const z = this.scale;
    const tab = (id, label) => {
      const on = this.tab === id;
      return div().id(`tl-tab-${id}`).h(39).flex().items_center().flex_none().cursor_pointer().text_size(13 * z)
        .text_color(on ? t.foreground : t.dim).border_b(2).border_color(on ? t.accent : CLEAR)
        .on_click((_e, cx) => { this.tab = id; cx.notify(); }).child(label);
    };
    const step = (id, name, by) => div().id(id).size(24).flex().items_center().justify_center().flex_none().rounded(6).cursor_pointer().text_color(t.dim)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.zoomBy(by, cx)).child(svg(icon(name)).size(13));
    return h_flex().h(40).flex_none().px(14).gap(14).items_center().border_b(1).border_color(t.border)
      .child(tab("timeline", "Timeline")).child(tab("shots", "Shots")).child(tab("agent", target.agent ?? "claude"))
      .child(div().flex_1()).child(step("tl-minus", "minus", -1)).child(step("tl-plus", "plus", 1));
  }

  card(t, data, target, off) {
    const z = this.scale, key = target.session, card = data.card, busy = Boolean(this.busy[key]), error = this.cardError[key];
    const done = card?.done === true;
    const tile = (name, color, spin) => div().size(22 * z).flex_none().flex().items_center().justify_center().rounded(6).bg(tint(color, "2b"))
      .child(spin ? svg(icon("spinner")).size(12 * z).text_color(color).spin(900) : svg(icon(name)).size(12 * z).text_color(color));
    const title = card?.title || one(data.title) || "Session";
    const state = card?.state || (busy ? "Writing the summary…" : one(data.recap?.x) || "No summary yet");
    const chips = [];
    const add = (kind, label, url) => { if (label && !chips.some((c) => c.label === label)) chips.push({ kind, label, url }); };
    for (const pr of data.prs) add("pr", pr.label, pr.url);
    for (const label of card?.prs ?? []) add("pr", String(label), null);
    for (const issue of data.issues) add("issue", issue.label, issue.url);
    for (const label of card?.issues ?? []) add("issue", String(label), null);
    const links = this.linksOpen ? data.links : data.links.slice(0, 4);
    const chip = (c, i) => {
      const color = c.kind === "pr" ? t.ansi5 : t.ansi2;
      return h_flex().id(`tl-chip-${i}`).h(22 * z).px(8).gap(5).items_center().flex_none().rounded(11 * z).bg(tint(color, "2b")).text_color(color).text_size(12 * z)
        .when(Boolean(c.url), (el) => el.cursor_pointer().on_click((_e, cx) => cx.open_url(c.url)))
        .child(svg(icon(c.kind)).size(12 * z)).child(c.label);
    };
    const link = (l, i) => {
      const preview = /(^|[.-])preview([.-]|$)/i.test(l.host);
      return h_flex().id(`tl-link-${i}`).h(22 * z).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => cx.open_url(l.url))
        .child(div().flex_none().max_w(190 * z).truncate().text_color(t.foreground).child(preview ? "Preview" : l.host))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(preview ? l.host : l.path))
        .child(div().flex_none().text_size(11 * z).text_color(t.dim).child(clock(l.t, off)));
    };
    return v_flex().mx(12).mt(12).mb(6).p(12).gap(9).flex_none().rounded(12).bg(t.raised).border_1().border_color(t.border).text_size(13 * z)
      .child(h_flex().gap(10).items_center()
        .child(tile("target", t.ansi4, false))
        .child(div().flex_1().min_w(0).truncate().text_size(15 * z).font_medium().text_color(t.foreground).child(title))
        .child(div().id("tl-refresh").size(24).flex().items_center().justify_center().flex_none().rounded(6).cursor_pointer().text_color(t.dim)
          .hover((s) => s.bg(t.hover)).tooltip("Write the summary again")
          .on_click((_e, cx) => { this.dirty = true; this.summarize(cx, target, true); cx.notify(); })
          .child(busy ? svg(icon("spinner")).size(13).spin(900) : svg(icon("refresh")).size(13))))
      .child(h_flex().gap(10).items_start()
        .child(tile(done ? "check" : "activity", done ? t.ansi4 : t.ansi3, busy && !card))
        .child(div().flex_1().min_w(0).pt(2 * z).text_color(t.muted).child(state)))
      .when(Boolean(card?.next), (el) => el.child(h_flex().gap(10).items_start()
        .child(tile("arrow", t.ansi5, false))
        .child(div().flex_1().min_w(0).pt(2 * z).text_color(t.foreground).child(card.next))))
      .when(chips.length > 0, (el) => el.child(h_flex().pl(22 * z + 10).gap(6).flex_wrap().children(chips.map(chip))))
      .when(data.links.length > 0, (el) => el.child(h_flex().gap(10).items_start()
        .child(tile("link", t.ansi6, false))
        .child(v_flex().flex_1().min_w(0).children(links.map(link))
          .when(data.links.length > 4, (list) => list.child(div().id("tl-links-more").h(20 * z).flex().items_center().cursor_pointer().text_size(11 * z).text_color(t.dim)
            .on_click((_e, cx) => { this.linksOpen = !this.linksOpen; cx.notify(); })
            .child(this.linksOpen ? "Show fewer links" : `+${data.links.length - 4} more links`))))))
      .when(Boolean(error), (el) => el.child(div().text_size(11 * z).text_color(t.ansi1).child(`Summary failed: ${error}`)));
  }

  line(t, state) {
    if (state === "working") return { w: 4, c: t.accent };
    if (state === "waiting") return { w: 4, c: t.ansi1 };
    return { w: 1.5, c: t.border };
  }

  rail(t, above, below, dot, y) {
    const mid = RAIL / 2, el = div().w(RAIL).flex_none().relative();
    if (!dot) {
      const s = this.line(t, above);
      return el.child(div().absolute().top(0).bottom(0).left(mid - s.w / 2).w(s.w).bg(s.c));
    }
    const a = above ? this.line(t, above) : null, b = below ? this.line(t, below) : null;
    return el
      .when(Boolean(a), (e) => e.child(div().absolute().top(0).h(y).left(mid - a.w / 2).w(a.w).bg(a.c)))
      .when(Boolean(b), (e) => e.child(div().absolute().top(y).bottom(0).left(mid - b.w / 2).w(b.w).bg(b.c)))
      .child(div().absolute().top(y - dot.r).left(mid - dot.r).size(dot.r * 2).rounded(dot.r).bg(dot.c).border(dot.b ?? 0).border_color(t.background));
  }

  gutter(t, text) {
    const z = this.scale;
    return div().w(52 * z).flex_none().flex().items_center().justify_end().pr(4).text_size(11 * z).text_color(t.dim).child(text ?? "");
  }

  strip() {
    return div().flex().w_full().flex_none();
  }

  eventRow(t, e, above, below, off, shots) {
    const z = this.scale, row = 26 * z, y = row / 2;
    if (e.kind === "shot") {
      const s = e.shot, ratio = s.w / s.h;
      let tw = 112 * z, th = tw / ratio;
      if (th > 104 * z) { th = 104 * z; tw = th * ratio; }
      return this.strip()
        .child(this.gutter(t, ""))
        .child(this.rail(t, above, below, { r: 4, c: t.accent, b: 0 }, y))
        .child(h_flex().flex_1().min_w(0).gap(10).py(6).pl(6).pr(12).items_start()
          .child(div().id(`tl-shot-${s.key}`).flex_none().p(3).rounded(6).bg(t.raised).border_1().border_color(t.border).cursor_pointer()
            .hover((style) => style.border_color(t.accent))
            .on_click(() => this.open(s, partner(s, shots), off))
            .child(image(s.thumb).w(tw).h(th).rounded(3)))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().text_size(11 * z).text_color(t.dim).child(clock(s.t, off)))
            .child(div().text_color(t.foreground).child(s.title))
            .when(Boolean(s.note), (el) => el.child(div().text_size(12 * z).text_color(t.dim).child(s.note)))));
    }
    const you = e.kind === "you", asked = e.kind === "asked";
    const who = you ? "You" : asked ? "Claude asked" : "Claude";
    const dot = you ? { r: 5, c: t.foreground, b: 2 } : asked ? { r: 4, c: t.ansi1, b: 0 } : { r: 4, c: t.ansi5, b: 0 };
    const more = (e.msgs ?? []).length > 0 && (e.n > 0 || one(e.msgs[e.msgs.length - 1]).length > one(e.x).length + 8);
    const open = more && this.expanded.has(e.id);
    return this.strip()
      .child(this.gutter(t, ""))
      .child(this.rail(t, above, below, dot, y))
      .child(v_flex().flex_1().min_w(0).pl(6).pr(12)
        .child(h_flex().id(`tl-row-${e.id}`).h(row).gap(6).items_center().min_w(0)
          .when(more, (el) => el.cursor_pointer().on_click((_e, cx) => {
            if (this.expanded.has(e.id)) this.expanded.delete(e.id); else this.expanded.add(e.id);
            cx.notify();
          }))
          .child(div().flex_none().text_color(asked ? t.ansi1 : you ? t.foreground : t.muted).when(you, (el) => el.font_medium()).child(who))
          .child(div().flex_none().text_size(12 * z).text_color(t.dim).child(clock(e.t, off)))
          .child(div().flex_1().min_w(0).truncate().text_color(you ? t.foreground : t.muted).child(e.x))
          .when(e.n > 0, (el) => el.child(div().flex_none().px(6).h(18 * z).flex().items_center().rounded(9 * z).bg(t.raised).text_size(11 * z).text_color(t.dim).child(`+${e.n}`))))
        .when(open, (el) => el.child(v_flex().gap(6).pb(8).children(e.msgs.map((text) =>
          div().px(8).py(5).rounded(6).bg(t.raised).text_size(12 * z).text_color(t.muted).child(text))))));
  }

  rows(t, data, target, now) {
    const z = this.scale, off = data.off ?? 0, row = 26 * z;
    const events = [
      ...data.rows.map((r, i) => ({ ...r, kind: r.k, id: `${r.t}-${i}` })),
      ...data.shots.map((s) => ({ kind: "shot", t: s.t, shot: s, id: `s-${s.key}` })),
    ].sort((a, b) => a.t - b.t);
    let state = "idle";
    for (const e of events) {
      e.before = state;
      if (e.kind === "you") state = "working";
      else if (e.kind === "claude") state = e.end ? "idle" : "working";
      else if (e.kind === "asked") state = "waiting";
      e.after = state;
    }
    const live = target.status === "working" ? "working" : target.status === "blocked" ? "waiting" : state === "waiting" ? "waiting" : "idle";
    const out = [this.strip()
      .child(this.gutter(t, ""))
      .child(this.rail(t, null, events.length ? live : null, { r: 7, c: live === "waiting" ? t.ansi1 : t.accent, b: 3 }, row / 2))
      .child(h_flex().h(row).pl(6).gap(8).items_center()
        .child(div().text_color(live === "waiting" ? t.ansi1 : t.accent).font_medium().child("Now"))
        .child(div().text_size(12 * z).text_color(t.dim).child(clock(now, off))))];
    let newer = now, day = null;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i], between = i === events.length - 1 ? live : e.after, gap = newer - e.t;
      if (between !== "working" && gap >= 10 * MIN) {
        out.push(this.strip().h(row)
          .child(this.gutter(t, `(${span(gap)})`))
          .child(div().w(RAIL).flex_none().flex().items_center().justify_center().text_color(between === "waiting" ? t.ansi1 : t.dim).child(svg(icon("zigzag")).w(RAIL).h(row))));
      } else if (between === "working" && gap >= 5 * MIN) {
        const mark = Math.floor((newer + off) / QUARTER) * QUARTER - off;
        if (mark > e.t && mark < newer) {
          out.push(this.strip().h(18 * z)
            .child(this.gutter(t, clock(mark, off)))
            .child(this.rail(t, between, null, null, 0)));
        }
      }
      if (dayOf(e.t, off) !== day) {
        day = dayOf(e.t, off);
        out.push(this.strip().h(22 * z)
          .child(this.gutter(t, ""))
          .child(this.rail(t, between, null, null, 0))
          .child(div().pl(6).flex().items_center().text_size(12 * z).text_color(t.dim).child(dayLabel(e.t, now, off))));
      }
      out.push(this.eventRow(t, e, between, i === 0 ? null : e.before, off, data.shots));
      newer = e.t;
    }
    if (data.older > 0) {
      out.push(div().id("tl-older").mx(12).my(10).h(28).flex().items_center().justify_center().flex_none().rounded(7).border_1().border_color(t.border)
        .cursor_pointer().text_size(12 * z).text_color(t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.limit += 800; this.dirty = true; this.load(cx, target); cx.notify(); })
        .child(`Show ${data.older} older turns`));
    }
    return out;
  }

  shotsTab(t, data, off) {
    const z = this.scale, zoom = settings().zoom || 1;
    const width = Math.max(180, this.size.width / zoom - 24 - 14);
    const shots = [...data.shots].reverse();
    if (!shots.length) {
      return [div().p(16).text_size(12 * z).text_color(t.dim).child("No screenshot for this session. The agent saves screenshots to ~/screenshots/<project>/ with a note file of the same name.")];
    }
    const hint = div().px(14).pt(10).pb(2).text_size(11 * z).text_color(t.dim)
      .child(this.picked ? "Click a second screenshot to compare. Click the same screenshot again to open it." : "Click two screenshots to compare them.");
    return [hint, ...shots.map((s) => {
      const picked = this.picked === s.key, h = Math.min(width * s.h / s.w, 420), w = h * s.w / s.h;
      return v_flex().id(`tl-card-${s.key}`).mx(12).mt(10).p(6).gap(6).flex_none().rounded(8).bg(t.raised).border_1().border_color(picked ? t.accent : t.border).cursor_pointer()
        .on_click((_e, cx) => {
          if (!this.picked) { this.picked = s.key; cx.notify(); return; }
          const first = data.shots.find((item) => item.key === this.picked);
          this.picked = null; cx.notify();
          if (!first || first.key === s.key) this.open(s, null, off); else this.open(first, s, off);
        })
        .child(h_flex().justify_center().child(image(s.thumb).w(w).h(h).rounded(4)))
        .child(h_flex().gap(8).items_center().px(2)
          .child(div().flex_none().text_size(11 * z).text_color(t.dim).child(clock(s.t, off)))
          .child(div().flex_1().min_w(0).truncate().text_size(13 * z).text_color(t.foreground).child(s.title)))
        .when(Boolean(s.note), (el) => el.child(div().px(2).pb(2).text_size(12 * z).text_color(t.dim).child(s.note)));
    }), div().h(12).flex_none()];
  }

  agentTab(t, data, target, off, now) {
    const z = this.scale;
    const fact = (label, value) => h_flex().gap(8).text_size(12 * z)
      .child(div().w(72 * z).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(String(value ?? "unknown")));
    const facts = v_flex().mx(12).mt(12).p(10).gap(4).flex_none().rounded(8).bg(t.raised).border_1().border_color(t.border)
      .child(fact("Session", target.session))
      .child(fact("Branch", data.branch))
      .child(fact("Model", data.model))
      .child(fact("Started", data.started ? `${dayLabel(data.started, now, off)} ${clock(data.started, off)}` : null))
      .child(fact("Prompts", data.prompts))
      .child(fact("Transcript", `${(data.size / 1048576).toFixed(1)} MB`));
    const answers = [...data.answers].reverse();
    if (!answers.length) return [facts, div().p(16).text_size(12 * z).text_color(t.dim).child("No finished answer in this session yet.")];
    return [facts, ...answers.map((a, i) => v_flex().mx(12).mt(12).gap(4).flex_none()
      .child(div().text_size(11 * z).text_color(t.dim).child(`${dayLabel(a.t, now, off)} ${clock(a.t, off)}`))
      .child(div().p(10).rounded(8).bg(t.raised).border_1().border_color(t.border).text_size(13 * z).text_color(t.foreground)
        .child(TextView.markdown(`tl-answer-${a.t}-${i}`, a.x).selectable(true)))), div().h(12).flex_none()];
  }

  render(cx) {
    if (this.cmp) return this.renderCompare(cx);
    const t = theme(), z = this.scale, target = this.target(), now = Date.now();
    if (target.session !== this.want) {
      this.want = target.session; this.data = null; this.loaded = null; this.expanded = new Set(); this.limit = 400; this.picked = null; this.linksOpen = false; this.dirty = true;
    }
    const sig = [target.session, target.term?.turn, target.status, target.term?.status_ms].join("|");
    if (sig !== this.sig) { this.sig = sig; this.dirty = true; }
    const usable = this.usable(target), shown = this.shown();
    if (shown && usable && this.dirty && !this.loading && now - this.lastLoad > 800) { this.dirty = false; this.load(cx, target); }
    const data = usable && this.loaded === target.session ? this.data : null;
    if (shown && data?.ok) this.summarize(cx, target, false);
    const off = data?.off ?? 0;
    const note = (text, color) => [div().p(16).text_size(12 * z).text_color(color ?? t.dim).child(text)];
    let body;
    if (!target.address) body = note("Focus an agent pane to see its timeline.");
    else if (target.remote) body = note("This pane runs on another machine. The timeline reads local sessions only.");
    else if (!usable) body = note("No Claude Code session in this pane.");
    else if (!data) body = note("Loading the timeline…");
    else if (!data.ok) body = note(data.error ?? "Cannot read the session", t.ansi1);
    else if (this.tab === "shots") body = this.shotsTab(t, data, off);
    else if (this.tab === "agent") body = this.agentTab(t, data, target, off, now);
    else body = [this.card(t, data, target, off), div().h(6).flex_none(), ...this.rows(t, data, target, now), div().h(14).flex_none()];
    const scroll = `tl-scroll-${this.tab}`;
    return v_flex().id("timeline").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13 * z)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .child(this.header(t, target))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id(scroll).absolute().inset_0().overflow_y_scroll().children(body))
        .child(Scrollbar.vertical(scroll).absolute().inset_0()));
  }

  startCompare(compare, cx) {
    const zoom = settings().zoom || 1;
    this.cmp = { a: compare.a, b: compare.b ?? null, pos: 0.5, paths: {}, error: null, off: compare.off ?? 0 };
    if (compare.box) this.size = { width: compare.box.width * zoom, height: compare.box.height * zoom };
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (const shot of [this.cmp.a, this.cmp.b]) {
        if (!shot) continue;
        try {
          const result = await exec("python3", ["-I", helper(), "full", shot.src], { timeout: 30000 });
          const out = JSON.parse(result.stdout);
          if (out.ok) this.cmp.paths[shot.key] = out.path; else this.cmp.error = out.error;
        } catch (error) { this.cmp.error = String(error); }
      }
      this.handle.focus();
      cx.notify();
    });
  }

  renderCompare(_cx) {
    const t = theme(), c = this.cmp, zoom = settings().zoom || 1, off = c.off;
    const close = () => closeOverlay(props()?.overlay);
    const availW = Math.max(200, this.size.width / zoom - 48), availH = Math.max(160, this.size.height / zoom - 64 - 40);
    const ratio = c.a.w / c.a.h;
    const w = Math.floor(Math.min(availW, availH * ratio)), h = Math.floor(w / ratio);
    const pa = c.paths[c.a.key], pb = c.b ? c.paths[c.b.key] : null;
    const x = Math.round(c.pos * w);
    const sub = c.b
      ? `${clock(c.a.t, off)} ${c.a.title} ↔ ${clock(c.b.t, off)} ${c.b.title} · drag the slider, or ← →`
      : `${clock(c.a.t, off)} ${c.a.title}`;
    const button = (id, name, act, tip) => div().id(id).size(28).flex().items_center().justify_center().flex_none().rounded(6).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover)).tooltip(tip).on_click((_e, cx) => { act(); cx.notify(); }).child(svg(icon(name)).size(15));
    const badge = (text) => div().absolute().top(10).h(22).px(8).flex().items_center().rounded(6).bg("#000000b3").text_color("#ffffff").text_size(12).child(text);
    const ready = Boolean(pa) && (!c.b || Boolean(pb));
    let stage = div().id("tl-stage").relative().w(w).h(h).flex_none().rounded(6).overflow_hidden().bg(t.raised).border_1().border_color(t.border);
    if (!ready) {
      stage = stage.flex().items_center().justify_center().text_size(12).text_color(c.error ? t.ansi1 : t.dim).child(c.error ?? "Loading the screenshots…");
    } else if (!c.b) {
      stage = stage.child(image(pa).absolute().left(0).top(0).w(w).h(h));
    } else {
      stage = stage
        .on_mouse_down("left", (_e, cx) => { this.drag = true; this.handle.focus(); cx.stop_propagation(); })
        .on_window_mouse_move((e, cx) => {
          if (!this.drag) return;
          if (e.pressed_button !== "left") { this.drag = false; return; }
          const lx = e.local_position?.x;
          if (typeof lx === "number") { c.pos = clamp(lx / zoom / w, 0, 1); cx.notify(); }
        })
        .child(image(pb).absolute().left(0).top(0).w(w).h(h))
        .child(div().absolute().left(0).top(0).w(x).h(h).overflow_hidden().child(image(pa).absolute().left(0).top(0).w(w).h(h)))
        .child(div().absolute().left(x - 1).top(0).w(2).h(h).bg("#ffffffe6"))
        .child(div().absolute().left(x - 15).top(h / 2 - 15).size(30).rounded(15).bg("#ffffff").border_1().border_color("#00000040").flex().items_center().justify_center()
          .child(svg(icon("drag")).size(15).text_color("#222222")))
        .child(badge(clock(c.a.t, off)).left(10))
        .child(badge(clock(c.b.t, off)).right(10));
    }
    return v_flex().id("timeline-compare").size_full().min_h(0).bg(t.background).text_color(t.foreground).track_focus(this.handle)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_key_down((e, cx) => {
        if (!c.b || (e.key !== "left" && e.key !== "right")) return;
        const by = e.modifiers?.shift ? 0.1 : 0.02;
        c.pos = clamp(c.pos + (e.key === "left" ? -by : by), 0, 1);
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().h(64).flex_none().px(16).gap(12).items_center().border_b(1).border_color(t.border)
        .child(h_flex().id("tl-back").h(28).px(8).gap(4).items_center().flex_none().rounded(6).cursor_pointer().text_size(13).text_color(t.muted)
          .hover((s) => s.bg(t.hover)).on_click(() => close()).child(svg(icon("back")).size(14)).child("Back"))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(14).font_medium().child(c.b ? "Compare" : "Screenshot"))
          .child(div().text_size(12).text_color(t.dim).truncate().child(sub)))
        .when(Boolean(c.b), (el) => el.child(button("tl-swap", "swap", () => { const a = c.a; c.a = c.b; c.b = a; }, "Swap the two sides")))
        .child(button("tl-close", "close", close, "Close")))
      .child(div().flex_1().min_h(0).flex().items_center().justify_center().child(stage));
  }
}
