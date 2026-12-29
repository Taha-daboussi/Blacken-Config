import { exec, home, notify } from "herdr";

let shown = false;

export async function syncBoard(visible) {
  if (visible === shown) return;
  shown = visible;
  if (!visible) return;
  const result = await exec(`${home()}/.local/bin/herdr-draw`, ["view"]).catch((e) => ({ code: 1, stderr: String(e) }));
  if (result.code !== 0) notify({ title: "Can't open the drawing board", body: result.stderr.trim().slice(0, 240), level: "error" });
}
