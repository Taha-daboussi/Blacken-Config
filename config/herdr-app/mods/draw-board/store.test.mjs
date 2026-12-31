import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "herdr" && specifier !== "websocket") return next(specifier, context);
    return { url: "data:text/javascript,export const exec = 0, home = 0, notify = 0, WebSocket = 0;", shortCircuit: true };
  },
});

const { boardOf } = await import("./store.js");

const box = (id, x, y) => ({ id, type: "rectangle", x, y, width: 400, height: 2000 });
const board = (name, size) => Object.assign(boardOf(name), { size });
const load = (value, elements) => value.receive({ type: "initial_elements", elements });

test("a plan is framed when its shapes arrive after the request", () => {
  const value = board("late", { width: 368, height: 800 });
  value.fit(["plan-a-title"]);
  load(value, [box("plan-a-title", 0, 500)]);
  assert.equal(value.zoom, 344 / 400);
  assert.equal(value.pan.y + 500 * value.zoom, 96);
});

test("a plan is framed when the panel gets its size later", () => {
  const value = board("small", { width: 0, height: 0 });
  load(value, [box("plan-a-title", 0, 500)]);
  value.fit(["plan-a-title"]);
  value.size = { width: 368, height: 800 };
  value.settle();
  assert.equal(value.zoom, 344 / 400);
});

test("the drawing is still fitted when the plan shapes are gone", () => {
  const value = board("erased", { width: 800, height: 800 });
  value.fit(["plan-a-title"]);
  load(value, [box("mine", 0, 0)]);
  assert.equal(value.fitted, true);
  assert.equal(value.wanted, null);
  assert.equal(value.zoom, (800 - 170) / 2000);
});
