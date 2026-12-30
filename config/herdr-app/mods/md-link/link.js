import { exec, readTextFile, writeTextFile, run, home } from "herdr";

const LINE_SUFFIX = /(:\d+(:\d+|-\d+)?|#L\d+(-L?\d+)?)$/;
const TRAILING_PUNCTUATION = /[.,:;!?)\]}>'"`]+$/;
const ABSOLUTE = /^([A-Za-z]:)?\//;

function normalize(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

async function absolutePath(link, source) {
  if (link.path) return link.path;
  const raw = link.raw.replace(TRAILING_PUNCTUATION, "");
  const path = raw.startsWith("file:")
    ? decodeURIComponent(raw.replace(/^file:\/\/[^/]*/, ""))
    : raw.replace(LINE_SUFFIX, "");
  if (path.startsWith("~/")) {
    const env = await exec("printenv", ["HOME"], { on: source.machine });
    return env.stdout.trim() + path.slice(1);
  }
  if (ABSOLUTE.test(path)) return path;
  if (!source.cwd) throw new Error(`No folder is known for the relative path ${path}`);
  return `${source.cwd}/${path}`;
}

async function localCopy(path, machine) {
  const text = await readTextFile(path, { on: machine });
  if (text === null) throw new Error(`File not found on ${machine}: ${path}`);
  const copy = `${home()}/.cache/herdr-md-remote/${normalize(machine)}/${normalize(path).replace(":", "")}`;
  await exec("mkdir", ["-p", copy.slice(0, copy.lastIndexOf("/"))]);
  await writeTextFile(copy, text, await readTextFile(copy));
  return copy;
}

export async function handleLink({ link, source }) {
  if (link.kind !== "file") return "pass";
  const path = await absolutePath(link, source);
  const file = source.machine ? await localCopy(path, source.machine) : path;
  run("pane.split", { direction: "right", mod: "herdr-md", props: { file }, pane: source.pane ?? undefined });
  return "handled";
}
