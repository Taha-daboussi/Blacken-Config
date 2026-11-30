import { exec, notify, shared, setShared, spaces, home } from "herdr";

const POLL_MS = 120000;
const SYNC_MS = 900000;
const TICK_MS = 1500;
const MAX_TOASTS = 3;

function spaceFor(repo) {
  const local = spaces().filter((s) => !s.machine);
  const want = (repo ?? "").toLowerCase();
  const base = (folder) => (folder ?? "").split("/").filter(Boolean).pop()?.toLowerCase();
  return (want && (local.find((s) => s.name.toLowerCase() === want) ?? local.find((s) => base(s.folder) === want)))
    ?? local.find((s) => s.active) ?? local[0] ?? null;
}

function openArgs(item) {
  const space = spaceFor(item.repo);
  return {
    space: space?.id,
    folder: space?.folder || home(),
    name: `▶ ${item.key ?? item.task}`,
    argv: ["sh", "-c", `dispatch-watch ${item.task}; exec "\${SHELL:-sh}" -l`],
    focus: true,
  };
}

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; } catch { return fallback; }
}

async function poll() {
  let r;
  try {
    r = await exec("dispatch-watch", ["--json"], { timeout: 120000 });
  } catch (e) {
    setShared("videos.error", `dispatch-watch did not start: ${e}`);
    return;
  }
  const lines = r.stdout.split("\n").filter(Boolean);
  const items = [], bad = [];
  for (const line of lines) {
    try { items.push(JSON.parse(line)); } catch { bad.push(line.slice(0, 80)); }
  }
  const notes = r.stderr.split("\n").filter(Boolean);
  if (bad.length) notes.push(`${bad.length} bad line(s) from dispatch-watch --json: ${bad[0]}`);
  if (r.code !== 0) notes.unshift(`dispatch-watch --json failed (exit ${r.code})`);
  setShared("videos.error", notes.length ? notes.join("\n") : null);
  if (r.code !== 0) return;

  let baseline = load("videos.baseline", null);
  if (baseline == null) { baseline = Math.floor(Date.now() / 1000); localStorage.setItem("videos.baseline", JSON.stringify(baseline)); }
  const toasted = new Set(load("videos.toasted", []));
  for (const item of items) {
    item.fresh = !item.watched && item.time >= baseline;
    item.open = openArgs(item);
  }
  items.sort((a, b) => b.time - a.time);
  setShared("videos.items", items);
  setShared("videos.at", Date.now());

  try {
    const s = await exec("dispatch-watch", ["--sync"], { timeout: SYNC_MS });
    if (s.code !== 0) notes.push(`dispatch-watch --sync failed (exit ${s.code}): ${s.stderr.trim().split("\n").pop() ?? ""}`);
  } catch (e) {
    notes.push(`dispatch-watch --sync did not finish: ${e}`);
  }
  setShared("videos.error", notes.length ? notes.join("\n") : null);

  const opened = new Set(shared("videos.opened") ?? []);
  const toToast = items.filter((i) => i.fresh && !opened.has(i.id) && !toasted.has(i.id));
  toToast.slice(0, MAX_TOASTS).forEach((i) => notify({
    title: `${i.phase === "done" ? "Done" : "Plan"} video ready: ${i.key ?? i.task}`,
    body: i.title ?? i.task,
    level: "info",
    action: { name: "tab.new", args: i.open },
  }));
  if (toToast.length > MAX_TOASTS) notify({ title: `${toToast.length - MAX_TOASTS} more new videos`, body: "Open the Videos list in the top bar.", level: "info" });
  toToast.forEach((i) => toasted.add(i.id));
  localStorage.setItem("videos.toasted", JSON.stringify([...toasted].slice(-500)));
}

export function newVideoCount() {
  const opened = new Set(shared("videos.opened") ?? []);
  return (shared("videos.items") ?? []).filter((i) => i.fresh && !opened.has(i.id)).length;
}

export function startVideoWatch(cx) {
  cx.spawn(async (cx) => {
    let last = 0, asked = shared("videos.refresh") ?? 0;
    for (;;) {
      const want = shared("videos.refresh") ?? 0;
      if (Date.now() - last >= POLL_MS || want !== asked) {
        asked = want;
        last = Date.now();
        await poll();
      }
      await cx.sleep(TICK_MS);
    }
  });
}
