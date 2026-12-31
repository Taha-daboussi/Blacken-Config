import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build, diff, lint, ranks, reviewText } from "./model.mjs";

const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));

const plan = () => ({
  id: "demo",
  title: "Demo plan",
  views: [{
    id: "flow", title: "The API reads the store",
    nodes: [{ id: "api", label: "API" }, { id: "db", label: "Database", kind: "store" }],
    edges: [{ from: "api", to: "db", label: "reads rows" }],
  }],
  decisions: [{ id: "ttl", question: "How long?", options: ["1 day", "7 days"] }],
  steps: [{ id: "one", text: "Add the table." }],
});

test("lint accepts a correct plan", () => assert.deepEqual(lint(plan()), []));

test("lint names each problem", () => {
  const bad = plan();
  bad.id = "../x";
  bad.views[0].edges[0].to = "gone";
  bad.views[0].edges[0].label = "";
  bad.decisions[0].options = ["only"];
  const errors = lint(bad).join("\n");
  for (const part of ['"id"', "does not exist", "label", "two options"]) assert.match(errors, new RegExp(part.replace(/"/g, '"')));
});

test("ranks puts each node after its source and survives a cycle", () => {
  const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const rank = ranks(nodes, [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }, { from: "a", to: "c" }]);
  assert.deepEqual([rank.get("a"), rank.get("b"), rank.get("c")], [0, 1, 2]);
});

test("diff marks changed parts and names removed parts", () => {
  const next = plan();
  next.views[0].nodes[0].label = "Report API";
  next.steps = [];
  const changes = diff(plan(), next);
  assert.deepEqual(changes.changed, ["node:flow/api"]);
  assert.deepEqual(changes.removed, ['step "Add the table."']);
});

test("build gives each element a prefixed unique id and binds arrows", () => {
  const { elements, targets } = build(plan(), { version: 1, origin: [100, 50], changes: { changed: [], removed: [] } });
  const ids = elements.map((el) => el.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => id.startsWith("plan-demo-")));
  const arrow = elements.find((el) => el.type === "arrow");
  assert.equal(arrow.startElementId, "plan-demo-flow-n-api");
  assert.equal(targets[arrow.id].ref, "arrow:flow/api>db");
});

test("the review lists answers, comments and drawings", () => {
  const text = reviewText(
    { title: "Demo", version: 2, planFile: "/p.json", plan: plan(), answers: { ttl: "7 days" }, comments: [{ ref: null, name: null, text: "split it" }] },
    [{ id: "u1", type: "text", x: 1, y: 2, text: "audit log" }],
  );
  for (const part of ["ttl: How long? -> 7 days", "On the whole plan: split it", "text u1 at (1, 2): audit log", "Do not implement yet."]) assert.ok(text.includes(part), part);
});

let dir, url, server, scene, planFile;

const node = (args) => new Promise((done) => {
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, HERDR_DRAW_URL: url, HERDR_PLAN_DIR: join(dir, "plans"), HERDR_DRAW_BIN: join(dir, "board.mjs"), FAKE_DIR: dir };
  execFile(process.execPath, [cli, ...args], { env }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
});

const terminal = (info) => writeFile(join(dir, "terminal.json"), JSON.stringify(info));
const sent = () => readFile(join(dir, "sent.txt"), "utf8").catch(() => "");
const state = async () => JSON.parse(await readFile(join(dir, "plans/demo/state.json"), "utf8"));
const agent = { state: "live", status: { state: "idle" } };

before(async () => {
  server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ success: true, elements: scene }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(async (t) => {
  dir = await mkdtemp(join(tmpdir(), "plan-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  scene = [];
  planFile = join(dir, "plan.json");
  await writeFile(planFile, JSON.stringify(plan()));
  await writeFile(join(dir, "board.mjs"), "process.stdin.resume();\n");
  await writeFile(join(dir, "hc"), '#!/bin/sh\nif [ "$1" = get ]; then cat "$FAKE_DIR/terminal.json"; else printf "%s\\n" "$3" >> "$FAKE_DIR/sent.txt"; fi\n');
  await chmod(join(dir, "hc"), 0o755);
  await terminal(agent);
});

test("approve sends only after each decision has an answer", async () => {
  assert.equal((await node(["--terminal", "t1", "open", planFile])).code, 0);
  assert.match((await node(["--plan", "demo", "approve"])).stderr, /answer these decisions first/);
  assert.equal(await sent(), "");
  await node(["--plan", "demo", "answer", "--", "ttl", "7 days"]);
  assert.equal((await node(["--plan", "demo", "approve"])).code, 0);
  assert.match(await sent(), /is approved\. Decisions: ttl = 7 days\./);
  assert.equal((await state()).status, "approved");
});

for (const [name, info] of [
  ["a shell without an agent", { state: "live", status: null }],
  ["a blocked agent", { state: "live", status: { state: "blocked" } }],
  ["an ended terminal", { state: "finished", status: null }],
]) {
  test(`send types nothing into ${name}`, async () => {
    await node(["--terminal", "t1", "open", planFile]);
    await node(["--plan", "demo", "comment", "--", "split it"]);
    await terminal(info);
    const result = await node(["--plan", "demo", "send"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /nothing sent/);
    assert.equal(await sent(), "");
    assert.equal((await state()).status, "review");
  });
}

test("a new open before the send keeps unsent comments and drawings", async () => {
  await node(["--terminal", "t1", "open", planFile]);
  await node(["--plan", "demo", "comment", "--", "split it"]);
  scene = [{ id: "u1", type: "rectangle", x: 0, y: 0, width: 10, height: 10 }, { id: "plan-other-title", type: "text", x: 0, y: 0, width: 10, height: 10 }];
  await node(["--terminal", "t1", "open", planFile]);
  assert.equal((await state()).comments.length, 1);
  assert.equal((await node(["--plan", "demo", "send"])).code, 0);
  const review = await readFile(join(dir, "plans/demo/review-v2.md"), "utf8");
  assert.match(review, /split it/);
  assert.match(review, /rectangle u1/);
  assert.doesNotMatch(review, /plan-other-title/);
  await node(["--terminal", "t1", "open", planFile]);
  assert.equal((await state()).comments.length, 0);
});

test("an action with an older version number changes and sends nothing", async () => {
  await node(["--terminal", "t1", "open", planFile]);
  await node(["--terminal", "t1", "open", planFile]);
  await node(["--plan", "demo", "answer", "--", "ttl", "7 days"]);
  for (const args of [["approve"], ["send"], ["comment", "--", "old"], ["answer", "--", "ttl", "1 day"], ["close"]]) {
    const result = await node(["--plan", "demo", "--version", "1", ...args]);
    assert.equal(result.code, 1, args[0]);
    assert.match(result.stderr, /is now v2, you saw v1/, args[0]);
  }
  assert.equal(await sent(), "");
  const unchanged = await state();
  assert.deepEqual([unchanged.status, unchanged.answers, unchanged.comments], ["review", { ttl: "7 days" }, []]);
  assert.equal((await node(["--plan", "demo", "--version", "2", "approve"])).code, 0);
});

test("approve names what was drawn after the plan opened", async () => {
  await node(["--terminal", "t1", "open", planFile]);
  await node(["--plan", "demo", "answer", "--", "ttl", "7 days"]);
  scene = [{ id: "u1", type: "text", x: 1, y: 2, text: "use a queue" }];
  assert.equal((await node(["--plan", "demo", "approve"])).code, 0);
  assert.match(await sent(), /is approved\.[\s\S]*appeared on the board[\s\S]*text u1 at \(1, 2\): use a queue/);
});

for (const [name, change] of [
  ["question", (next) => { next.decisions[0].question = "How long for guests?"; }],
  ["options", (next) => { next.decisions[0].options.push("30 days"); }],
]) {
  test(`an answer is dropped when the ${name} of its decision changes`, async () => {
    await node(["--terminal", "t1", "open", planFile]);
    await node(["--plan", "demo", "answer", "--", "ttl", "7 days"]);
    await node(["--terminal", "t1", "open", planFile]);
    assert.deepEqual((await state()).answers, { ttl: "7 days" });
    const next = plan();
    change(next);
    await writeFile(planFile, JSON.stringify(next));
    await node(["--terminal", "t1", "open", planFile]);
    assert.deepEqual((await state()).answers, {});
  });
}

test("close tells the waiting agent", async () => {
  await node(["--terminal", "t1", "open", planFile]);
  assert.equal((await node(["--plan", "demo", "close"])).code, 0);
  assert.match(await sent(), /closed plan "Demo plan" v1 without a review/);
  assert.equal((await state()).status, "closed");
});

test("close still closes, and says so, when the agent cannot be told", async () => {
  await node(["--terminal", "t1", "open", planFile]);
  await terminal({ state: "finished", status: null });
  const result = await node(["--plan", "demo", "close"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /the plan is closed, but the agent was not told[\s\S]*the terminal ended/);
  assert.equal((await state()).status, "closed");
  assert.equal(await sent(), "");
});

test("close sends nothing for an approved plan", async () => {
  await node(["--terminal", "t1", "open", planFile]);
  await node(["--plan", "demo", "answer", "--", "ttl", "7 days"]);
  await node(["--plan", "demo", "approve"]);
  const before = await sent();
  assert.equal((await node(["--plan", "demo", "close"])).code, 0);
  assert.equal(await sent(), before);
});
