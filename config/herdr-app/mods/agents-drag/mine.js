import { spaces, panes, shared, setShared } from "herdr";

const MY_ROOT = { "hjazna-mbp": "/home/dev/blacken" };
const SETTLE_MS = 3000;
const firstSeen = new Map();

const isShared = (s) => Boolean(MY_ROOT[s.machine]);
const inside = (path, root) => path === root || Boolean(path?.startsWith(`${root}/`));

function worksInMyRoot(s, ps) {
  const root = MY_ROOT[s.machine];
  if (inside(s.folder, root)) return true;
  const tabs = new Set((s.tabs ?? []).map((t) => t.id));
  return ps.some((p) => tabs.has(p.tab) && inside(p.cwd, root));
}

export function mySpaces(all = spaces(), ps = panes()) {
  const mine = new Set(shared("spaces.mine") ?? []);
  return all.filter((s) => {
    if (!isShared(s) || s.active || mine.has(s.id)) return true;
    return worksInMyRoot(s, ps);
  });
}

export function learnMySpaces(now = Date.now()) {
  const known = shared("spaces.known") ?? [];
  const fresh = spaces().filter((s) => isShared(s) && !known.includes(s.id));
  if (!fresh.length) return;
  const ps = panes();
  const created = [];
  const others = [];
  for (const s of fresh) {
    if (!firstSeen.has(s.id)) firstSeen.set(s.id, now);
    if (s.active || worksInMyRoot(s, ps)) created.push(s.id);
    else if (now - firstSeen.get(s.id) > SETTLE_MS) others.push(s.id);
  }
  if (!created.length && !others.length) return;
  setShared("spaces.known", [...known, ...created, ...others]);
  if (created.length) setShared("spaces.mine", [...(shared("spaces.mine") ?? []), ...created]);
}
