import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, setShared, run, exec, home, panes } from "herdr";
import * as fs from "fs/promises";

const PLAY_MS = 2000;
const IPC = `
import json, socket, sys
s = socket.socket(socket.AF_UNIX)
s.settimeout(2)
s.connect(sys.argv[1])
f = s.makefile("rw")
for cmd in sys.argv[2:]:
    f.write(json.dumps({"command": json.loads(cmd)}) + "\\n")
    f.flush()
    while True:
        r = json.loads(f.readline())
        if "event" not in r:
            break
    print(json.dumps(r.get("data")))
`;

async function mpv(sock, ...cmds) {
  const r = await exec("python3", ["-c", IPC, sock, ...cmds.map((c) => JSON.stringify(c))], { timeout: 5000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `exit ${r.code}`);
  return r.stdout.trim().split("\n").map((l) => JSON.parse(l));
}

function ago(sec) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export default class Videos extends View {
  init(_props, cx) {
    this.playing = [];
    this.playError = null;
    cx.timer.every(60000, () => cx.notify());
    cx.spawn(async (cx) => {
      for (;;) {
        await this.readPlaying();
        cx.notify();
        await cx.sleep(PLAY_MS);
      }
    });
  }

  async readPlaying() {
    const dir = `${home()}/.local/state/dispatch/playing`;
    let names = [];
    try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")); } catch { names = []; }
    const shown = new Set(panes().map((p) => p.terminal).filter(Boolean));
    const list = [];
    for (const n of names) {
      let p;
      try { p = JSON.parse(await fs.readFile(`${dir}/${n}`, "utf8")); } catch { continue; }
      if (!p.terminal || !shown.has(p.terminal)) continue;
      try {
        const [paused, pos, len] = await mpv(p.sock, ["get_property", "pause"], ["get_property", "time-pos"], ["get_property", "duration"]);
        list.push({ ...p, paused, pos, len });
      } catch {
        list.push({ ...p, paused: null });
      }
    }
    this.playing = list;
  }

  async toggle(p, cx) {
    try {
      await mpv(p.sock, ["cycle", "pause"]);
      this.playError = null;
    } catch (e) {
      this.playError = `Pause failed: ${e.message}`;
    }
    await this.readPlaying();
    cx.notify();
  }

  playingRow(t, p, items) {
    const item = items.find((i) => i.id === p.id);
    const clock = (s) => (s == null ? "" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
    const button = (id, label, onClick) => h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(11.5).bg(t.chrome).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
    return h_flex().id(`p-${p.pid}`).h(34).px(8).gap(8).flex_none().items_center().rounded(7).bg(t.selected)
      .child(div().flex_none().text_size(11).text_color(p.paused ? t.muted : t.working).child(p.paused ? "❚❚" : "▶"))
      .child(div().flex_none().w(72).truncate().text_size(11.5).text_color(t.dim).child(item?.key ?? p.task))
      .child(div().flex_1().min_w(0).truncate().child(item?.title ?? p.task))
      .when(p.pos != null, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${clock(p.pos)} / ${clock(p.len)}`)))
      .when(p.paused != null, (el) => el.child(button(`pp-${p.pid}`, p.paused ? "Play" : "Pause", (_e, cx) => this.toggle(p, cx))))
      .child(button(`go-${p.pid}`, "Go to", () => run("pane.focus", { terminal: p.terminal })));
  }

  open(item) {
    setShared("videos.opened", [...new Set([...(shared("videos.opened") ?? []), item.id])].slice(-500));
    run("tab.new", item.open);
  }

  row(t, item, isNew) {
    const done = item.phase === "done";
    return h_flex().id(`v-${item.id}`).h(30).px(8).gap(8).flex_none().items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(`${item.task} · ${item.machine === "here" ? "this computer" : item.machine}`)
      .on_click(() => this.open(item))
      .child(div().size(7).flex_none().rounded(4).bg(isNew ? t.accent : "#00000000"))
      .child(div().flex_none().w(40).text_size(10.5).font_semibold().text_color(done ? t.done : t.working).child(done ? "DONE" : "PLAN"))
      .child(div().flex_none().w(72).truncate().text_size(11.5).text_color(t.dim).child(item.key ?? item.task))
      .child(div().flex_1().min_w(0).truncate().text_color(isNew ? t.foreground : t.muted).child(item.title ?? item.task))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(item.time)));
  }

  section(t, title, items, opened, isNew) {
    if (!items.length) return [];
    return [
      div().px(8).pt(8).pb(3).flex_none().text_size(11).text_color(t.dim).child(`${title} · ${items.length}`),
      ...items.map((i) => this.row(t, i, isNew)),
    ];
  }

  render(cx) {
    const t = theme();
    const items = shared("videos.items") ?? [];
    const opened = new Set(shared("videos.opened") ?? []);
    const at = shared("videos.at");
    const error = shared("videos.error");
    const fresh = items.filter((i) => i.fresh && !opened.has(i.id));
    const older = items.filter((i) => !(i.fresh && !opened.has(i.id)));
    return v_flex().id("videos").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/videos/video.svg").size(14).flex_none().text_color(t.muted))
        .child(div().font_semibold().child("Videos"))
        .child(div().text_color(t.dim).text_size(12).child(at ? `${fresh.length} new` : ""))
        .child(div().flex_1())
        .child(h_flex().id("videos-refresh").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover((s) => s.bg(t.hover)).tooltip("Refresh")
          .on_click(() => setShared("videos.refresh", Date.now()))
          .child(svg("mods/linear/refresh.svg").size(13))))
      .when(this.playing.length > 0, (el) => el.child(v_flex().flex_none().px(8).pt(6).pb(6).gap(2).border_b(1).border_color(t.border)
        .child(div().px(8).pb(3).text_size(11).text_color(t.dim).child(`Playing now · ${this.playing.length}`))
        .children(this.playing.map((p) => this.playingRow(t, p, items)))
        .when(Boolean(this.playError), (el) => el.child(div().px(8).pt(3).text_size(11.5).text_color(t.blocked).child(this.playError)))))
      .when(Boolean(error), (el) => el.child(div().id("videos-err").m(10).p(10).flex_none().rounded(8).border_1().border_color(t.border)
        .text_size(12).text_color(t.blocked).child(error)))
      .child(v_flex().id("videos-list").flex_1().min_h(0).px(8).py(6).gap(1).overflow_y_scrollbar()
        .when(!at, (el) => el.child(div().p(6).text_color(t.muted).child("Loading…")))
        .when(Boolean(at) && !items.length, (el) => el.child(div().p(6).text_color(t.muted).child("No task has a video yet.")))
        .children(this.section(t, "New", fresh, opened, true))
        .children(this.section(t, "Older", older, opened, false)))
      .child(h_flex().h(26).flex_none().px(14).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child("Click: play in the repo's local space"));
  }
}
