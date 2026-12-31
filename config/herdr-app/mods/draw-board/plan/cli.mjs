#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { approvalText, build, closedText, diff, lint, reviewText } from "./model.mjs";

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: { dir: { type: "string" }, url: { type: "string" }, terminal: { type: "string" }, plan: { type: "string" }, version: { type: "string" }, target: { type: "string" } },
});

const app = join(homedir(), ".local/share/herdr-draw");
const dir = resolve(flags.dir ?? process.env.HERDR_PLAN_DIR ?? join(app, "plans"));
const url = flags.url ?? process.env.HERDR_DRAW_URL ?? "http://127.0.0.1:3777";
const draw = process.env.HERDR_DRAW_BIN ?? join(app, "node_modules/mcp-excalidraw-server/dist/bin.js");
const self = fileURLToPath(import.meta.url);

class Failure extends Error {}

const run = (file, args, { input, env } = {}) => new Promise((done, fail) => {
  let broken = null;
  const child = execFile(file, args, { env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
    const failed = error ?? broken;
    if (failed) fail(new Failure(`${file} ${args.join(" ")} failed: ${(stderr || stdout || failed.message).trim()}`));
    else done(stdout);
  });
  child.stdin.on("error", (error) => { broken = error; });
  child.stdin.end(input);
});

const board = (args, input) => run(process.execPath, [draw, ...args], { input, env: { EXPRESS_SERVER_URL: url, EXCALIDRAW_NO_AUTOSTART: "1" } });

async function elements() {
  let response;
  try {
    response = await fetch(`${url}/api/elements`);
  } catch {
    throw new Failure(`the drawing board at ${url} does not answer. Start it with: herdr-draw start`);
  }
  if (!response.ok) throw new Failure(`the drawing board answered HTTP ${response.status}`);
  return (await response.json()).elements;
}

const stateFile = (id) => join(dir, id, "state.json");

async function load(id) {
  if (!id) throw new Failure("give the plan with --plan <id>");
  try {
    return JSON.parse(await readFile(stateFile(id), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function existing(id) {
  const state = await load(id);
  if (!state) throw new Failure(`there is no plan "${id}"`);
  if (flags.version && Number(flags.version) !== state.version) throw new Failure(`plan "${id}" is now v${state.version}, you saw v${flags.version}. Read v${state.version} first.`);
  return state;
}

async function inReview(id) {
  const state = await existing(id);
  if (state.status !== "review") throw new Failure(`plan "${id}" does not wait for a review (status: ${state.status})`);
  return state;
}

async function save(state) {
  await mkdir(join(dir, state.id), { recursive: true });
  const temporary = `${stateFile(state.id)}.${process.pid}`;
  await writeFile(temporary, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`);
  await rename(temporary, stateFile(state.id));
}

const summary = (state) => ({ id: state.id, title: state.title, version: state.version, status: state.status, terminal: state.terminal, comments: state.comments.length });

const boundTo = (el, ids) => ids.has(el.id) || ids.has(el.containerId);

const planPart = (el) => [el.id, el.containerId].some((id) => String(id ?? "").startsWith("plan-"));

function freeSpot(others) {
  if (!others.length) return [0, 0];
  const right = Math.max(...others.map((el) => el.x + Math.abs(el.width ?? 0)));
  return [Math.round(right) + 240, Math.round(Math.min(...others.map((el) => el.y)))];
}

async function open(file) {
  if (!file) throw new Failure("usage: cli.mjs open <plan.json>");
  const planFile = resolve(file);
  let plan;
  try {
    plan = JSON.parse(await readFile(planFile, "utf8"));
  } catch (error) {
    throw new Failure(`cannot read ${planFile}: ${error.message}`);
  }
  const errors = lint(plan);
  if (errors.length) throw new Failure(`the plan has ${errors.length} problem(s):\n- ${errors.join("\n- ")}`);
  const terminal = flags.terminal ?? process.env.HC_TERMINAL_ID;
  if (!terminal) throw new Failure("no terminal to send the review to: run this in a Herdr terminal, or give --terminal <id>");

  const before = await load(plan.id);
  const scene = await elements();
  const mine = new Set(Object.keys(before?.targets ?? {}));
  const others = scene.filter((el) => !boundTo(el, mine));
  const version = (before?.version ?? 0) + 1;
  const origin = before?.origin ?? freeSpot(others);
  const changes = diff(before?.plan, plan);
  const built = build(plan, { version, origin, changes });

  const taken = others.filter((el) => built.targets[el.id] !== undefined);
  if (taken.length) throw new Failure(`the board already has elements with ids of this plan: ${taken.map((el) => el.id).join(", ")}. Use another plan id.`);

  const old = scene.filter((el) => boundTo(el, mine)).map((el) => el.id);
  if (old.length) await board(["delete", ...old]);
  await board(["add", "-"], JSON.stringify(built.elements));

  const unsent = before?.status === "review";
  const state = {
    id: plan.id, title: plan.title, version, status: "review", terminal, planFile, origin, plan, changes,
    targets: built.targets, baseline: unsent ? before.baseline : others.map((el) => el.id), comments: unsent ? before.comments : [],
    answers: Object.fromEntries((plan.decisions ?? []).filter((d) => !changes.changed.includes(`decision:${d.id}`) && d.options.includes(before?.answers?.[d.id])).map((d) => [d.id, before.answers[d.id]])),
  };
  await save(state);
  await mkdir(join(dir, plan.id), { recursive: true });
  await writeFile(join(dir, plan.id, `v${version}.json`), `${JSON.stringify(plan, null, 2)}\n`);

  let shown = true;
  try {
    const response = await fetch(`${url}/api/viewport`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scrollToElementIds: Object.keys(built.targets) }),
    });
    shown = response.ok;
  } catch {
    shown = false;
  }
  return { ...summary(state), shown, next: shown ? "Wait. The review arrives as your next message." : "Run `herdr-draw open` so the user sees the plan, then wait." };
}

async function comment(text) {
  const state = await inReview(flags.plan);
  if (!text?.trim()) throw new Failure("the comment is empty");
  let target = null;
  if (flags.target) {
    target = state.targets[flags.target] ?? null;
    if (!target) throw new Failure(`element ${flags.target} is not a part of plan "${state.id}"`);
  }
  state.comments.push({ ref: target?.ref ?? null, name: target?.name ?? null, text: text.trim() });
  await save(state);
  return summary(state);
}

async function uncomment(number) {
  const state = await inReview(flags.plan);
  const index = Number(number) - 1;
  if (!state.comments[index]) throw new Failure(`there is no comment ${number}`);
  state.comments.splice(index, 1);
  await save(state);
  return summary(state);
}

async function answer(decision, option) {
  const state = await inReview(flags.plan);
  const found = (state.plan.decisions ?? []).find((d) => d.id === decision);
  if (!found) throw new Failure(`there is no decision "${decision}"`);
  if (!found.options.includes(option)) throw new Failure(`"${option}" is not an option of "${decision}"`);
  if (state.answers[decision] === option) delete state.answers[decision];
  else state.answers[decision] = option;
  await save(state);
  return summary(state);
}

async function deliver(terminal, message) {
  let info;
  try {
    info = JSON.parse(await run("hc", ["get", terminal, "--json"]));
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    throw new Failure(`nothing sent to ${terminal}: the terminal is not there. ${error.message}`);
  }
  const status = info.status?.state;
  if (info.state !== "live" || !["idle", "done", "working"].includes(status)) {
    const why = info.state !== "live" ? "the terminal ended" : status === "blocked" ? "the agent waits for an answer in its pane" : status === "error" ? "the agent reports an error in its pane" : "no agent runs in it";
    throw new Failure(`nothing sent to ${terminal}: ${why}`);
  }
  await run("hc", ["send", terminal, message]);
}

async function drawnSinceOpen(state) {
  const baseline = new Set(state.baseline), mine = new Set(Object.keys(state.targets));
  return (await elements()).filter((el) => !baseline.has(el.id) && !boundTo(el, mine) && !planPart(el));
}

async function send() {
  const state = await inReview(flags.plan);
  const drawn = await drawnSinceOpen(state);
  const answered = Object.keys(state.answers).length;
  if (!state.comments.length && !answered && !drawn.length) throw new Failure("nothing to send: add a comment, answer a decision, or draw on the board");
  const review = join(dir, state.id, `review-v${state.version}.md`);
  await writeFile(review, reviewText(state, drawn));
  await deliver(state.terminal, `The review of plan "${state.title}" v${state.version} is ready. Read ${review}. Change ${state.planFile}, then run: node ${self}${flags.dir ? ` --dir ${dir}` : ""}${flags.url ? ` --url ${url}` : ""} open ${state.planFile}`);
  state.status = "sent";
  await save(state);
  return { ...summary(state), review };
}

async function approve() {
  const state = await inReview(flags.plan);
  const open = (state.plan.decisions ?? []).filter((d) => !state.answers[d.id]);
  if (open.length) throw new Failure(`answer these decisions first: ${open.map((d) => d.question).join(" / ")}`);
  if (state.comments.length) throw new Failure("you have comments that are not sent: send the review, or remove them");
  await deliver(state.terminal, approvalText(state, await drawnSinceOpen(state)));
  state.status = "approved";
  await save(state);
  return summary(state);
}

async function close() {
  const state = await existing(flags.plan);
  const waiting = state.status === "review" || state.status === "sent";
  state.status = "closed";
  await save(state);
  if (waiting) {
    try {
      await deliver(state.terminal, closedText(state));
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      throw new Failure(`the plan is closed, but the agent was not told. ${error.message}`);
    }
  }
  return summary(state);
}

const commands = { open, comment, uncomment, answer, send, approve, close, status: async () => summary(await existing(flags.plan)) };

const [name, ...args] = positionals;
try {
  if (!commands[name]) throw new Failure(`usage: cli.mjs <${Object.keys(commands).join("|")}>`);
  console.log(JSON.stringify(await commands[name](...args)));
} catch (error) {
  if (!(error instanceof Failure)) throw error;
  console.error(error.message);
  process.exit(1);
}
