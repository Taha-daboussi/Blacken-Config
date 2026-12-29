import { exec, focused, home, notify } from "herdr";

export async function openDrawing() {
  const terminal = focused()?.terminal;
  if (!terminal) {
    notify({ title: "Can't open the drawing board here", body: "Click a terminal first.", level: "warning" });
    return;
  }
  const result = await exec(`${home()}/.local/bin/herdr-draw`, ["open", "--owner", terminal]).catch((e) => ({ code: 1, stderr: String(e) }));
  if (result.code !== 0) notify({ title: "Can't open the drawing board", body: result.stderr.trim().slice(0, 240), level: "error" });
}
