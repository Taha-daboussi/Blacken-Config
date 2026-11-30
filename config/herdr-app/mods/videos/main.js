import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, setShared, run } from "herdr";

function ago(sec) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export default class Videos extends View {
  init(_props, cx) {
    cx.timer.every(60000, () => cx.notify());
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
