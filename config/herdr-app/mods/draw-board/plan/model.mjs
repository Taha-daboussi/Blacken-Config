export const KINDS = ["service", "store", "queue", "person", "external"];
export const STATUSES = ["new", "changed", "removed"];

const MAX_NODES = 12;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LINE = 1.25;
const TEXT_WIDTH = 460;
const ROW_GAP = 100;
const CLEAR = 8;

const COLORS = {
  new: ["#2f9e44", "#b2f2bb"],
  changed: ["#f08c00", "#ffec99"],
  removed: ["#e03131", "#ffc9c9"],
  none: ["#1e1e1e", "transparent"],
};

const ROOM = { ellipse: { wrap: 12, share: 0.6 }, diamond: { wrap: 10, share: 0.4 }, rectangle: { wrap: 16, share: 1 } };
const SHAPES = {
  service: { type: "rectangle", roundness: { type: 3 } },
  store: { type: "ellipse" },
  queue: { type: "diamond" },
  person: { type: "ellipse", strokeStyle: "dotted" },
  external: { type: "rectangle", strokeStyle: "dashed" },
};

export function wrap(text, width) {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const parts = word.match(new RegExp(`.{1,${width}}`, "g"));
      for (const part of parts) {
        if (line && line.length + part.length + 1 > width) {
          lines.push(line);
          line = part;
        } else line = line ? `${line} ${part}` : part;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function lint(plan) {
  const errors = [];
  const list = (value, name) => {
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    errors.push(`${name} must be a list`);
    return [];
  };
  const text = (value, name) => {
    if (typeof value !== "string" || !value.trim()) errors.push(`${name} must be a text that is not empty`);
  };
  const ids = (items, name) => {
    const seen = new Set();
    for (const item of items) {
      if (!ID.test(item?.id ?? "")) errors.push(`${name}: id "${item?.id}" must be lowercase letters, digits and hyphens`);
      else if (seen.has(item.id)) errors.push(`${name}: id "${item.id}" is used two times`);
      seen.add(item?.id);
    }
    return seen;
  };
  if (!plan || typeof plan !== "object") return ["the plan must be a JSON object"];
  if (!ID.test(plan.id ?? "")) errors.push('"id" must be lowercase letters, digits and hyphens');
  text(plan.title, '"title"');
  const views = list(plan.views, "views"), decisions = list(plan.decisions, "decisions");
  const steps = list(plan.steps, "steps"), risks = list(plan.risks, "risks");
  if (!views.length && !steps.length) errors.push("the plan needs at least one view or one step");
  ids(views, "views");
  for (const view of views) {
    const at = `view "${view?.id}"`;
    text(view?.title, `${at}: title`);
    const nodes = list(view?.nodes, `${at}: nodes`), edges = list(view?.edges, `${at}: edges`);
    const known = ids(nodes, `${at}: nodes`), pairs = new Set();
    if (!nodes.length) errors.push(`${at} has no nodes`);
    if (nodes.length > MAX_NODES) errors.push(`${at} has ${nodes.length} nodes, the limit is ${MAX_NODES}: split it`);
    for (const node of nodes) {
      text(node?.label, `${at}: label of "${node?.id}"`);
      if (node?.kind !== undefined && !KINDS.includes(node.kind)) errors.push(`${at}: kind "${node.kind}" must be one of ${KINDS.join(", ")}`);
      if (node?.status !== undefined && !STATUSES.includes(node.status)) errors.push(`${at}: status "${node.status}" must be one of ${STATUSES.join(", ")}`);
    }
    for (const edge of edges) {
      const name = `${at}: arrow ${edge?.from} -> ${edge?.to}`;
      if (!known.has(edge?.from) || !known.has(edge?.to)) errors.push(`${name} points to a node that does not exist`);
      if (edge?.from === edge?.to) errors.push(`${name} starts and ends on the same node`);
      if (pairs.has(`${edge?.from}>${edge?.to}`)) errors.push(`${name} is there two times`);
      pairs.add(`${edge?.from}>${edge?.to}`);
      text(edge?.label, `${name}: label`);
      if (edge?.status !== undefined && !STATUSES.includes(edge.status)) errors.push(`${name}: status "${edge.status}" must be one of ${STATUSES.join(", ")}`);
    }
  }
  ids(decisions, "decisions");
  for (const decision of decisions) {
    text(decision?.question, `decision "${decision?.id}": question`);
    const options = list(decision?.options, `decision "${decision?.id}": options`);
    if (options.length < 2) errors.push(`decision "${decision?.id}" needs two options or more`);
    options.forEach((option) => text(option, `decision "${decision?.id}": option`));
  }
  for (const [items, name] of [[steps, "steps"], [risks, "risks"]]) {
    ids(items, name);
    items.forEach((item) => text(item?.text, `${name} "${item?.id}": text`));
  }
  return errors;
}

function parts(plan) {
  const out = new Map();
  for (const view of plan.views ?? []) {
    const names = new Map(view.nodes.map((node) => [node.id, node.label]));
    for (const node of view.nodes) {
      out.set(`node:${view.id}/${node.id}`, { name: `box "${node.label}"`, value: [node.label, node.kind, node.status] });
    }
    for (const edge of view.edges ?? []) {
      out.set(`arrow:${view.id}/${edge.from}>${edge.to}`,
        { name: `arrow "${names.get(edge.from)}" -> "${names.get(edge.to)}" (${edge.label})`, value: [edge.label, edge.status] });
    }
  }
  for (const d of plan.decisions ?? []) out.set(`decision:${d.id}`, { name: `decision "${d.question}"`, value: [d.question, d.options] });
  for (const s of plan.steps ?? []) out.set(`step:${s.id}`, { name: `step "${s.text}"`, value: [s.text] });
  for (const r of plan.risks ?? []) out.set(`risk:${r.id}`, { name: `risk "${r.text}"`, value: [r.text] });
  return out;
}

export function diff(before, after) {
  if (!before) return { changed: [], removed: [] };
  const old = parts(before), now = parts(after);
  return {
    changed: [...now].filter(([ref, part]) => JSON.stringify(old.get(ref)?.value) !== JSON.stringify(part.value)).map(([ref]) => ref),
    removed: [...old].filter(([ref]) => !now.has(ref)).map(([, part]) => part.name),
  };
}

export function ranks(nodes, edges) {
  const next = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) next.get(edge.from).push(edge.to);
  const state = new Map(), order = [], forward = [];
  const visit = (id) => {
    state.set(id, "open");
    for (const to of next.get(id)) {
      if (state.get(to) === "open") continue;
      forward.push([id, to]);
      if (!state.has(to)) visit(to);
    }
    state.set(id, "done");
    order.unshift(id);
  };
  const targets = new Set(edges.map((edge) => edge.to));
  for (const node of [...nodes.filter((n) => !targets.has(n.id)), ...nodes]) if (!state.has(node.id)) visit(node.id);
  const rank = new Map(order.map((id) => [id, 0]));
  for (const id of order) {
    for (const [from, to] of forward) if (from === id) rank.set(to, Math.max(rank.get(to), rank.get(from) + 1));
  }
  return rank;
}

const hits = ([ax, ay], [bx, by], box) => {
  let enter = 0, leave = 1;
  for (const [start, delta, low, high] of [[ax, bx - ax, box.x - CLEAR, box.x + box.width + CLEAR], [ay, by - ay, box.y - CLEAR, box.y + box.height + CLEAR]]) {
    if (!delta) {
      if (start <= low || start >= high) return false;
      continue;
    }
    const [near, far] = [(low - start) / delta, (high - start) / delta].sort((a, b) => a - b);
    enter = Math.max(enter, near);
    leave = Math.min(leave, far);
  }
  return enter < leave;
};

const centre = (box) => [box.x + box.width / 2, box.y + box.height / 2];

function around(from, to, lane, shift) {
  const down = to.y > from.y, step = down ? 1 : -1;
  const start = [from.x + from.width / 2, (down ? from.y + from.height : from.y) + step * CLEAR];
  const end = [to.x + to.width / 2, (down ? to.y : to.y + to.height) - step * CLEAR];
  const out = start[1] + step * (18 + shift), back = end[1] - step * (16 + shift);
  const path = [start, [start[0], out], [lane, out], [lane, back], [end[0], back], end];
  return { x: start[0], y: start[1], points: path.map(([x, y]) => [x - start[0], y - start[1]]) };
}

export function build(plan, { version, origin, changes }) {
  const elements = [], targets = {}, names = parts(plan), changed = new Set(changes.changed);
  const [left, top] = origin;
  let y = top;

  const add = (element, ref) => {
    const id = `plan-${plan.id}-${element.id}`;
    elements.push({ ...element, id });
    targets[id] = ref ? { ref, name: names.get(ref).name } : null;
    return id;
  };
  const free = (key, text, size, width, color = "#1e1e1e") => {
    const lines = wrap(text, Math.floor(width / (size * 0.56)));
    add({ id: key, type: "text", x: left, y, width, height: lines.length * size * LINE, text: lines.join("\n"), fontSize: size, fontFamily: "helvetica", strokeColor: color });
    y += lines.length * size * LINE + 16;
  };
  const styled = (status, ref) => {
    const [strokeColor, backgroundColor] = COLORS[status ?? "none"];
    return {
      strokeColor, backgroundColor, fillStyle: "solid", roughness: 0, opacity: 100, fontFamily: "helvetica",
      strokeWidth: changed.has(ref) ? 4 : 2, ...(status === "removed" ? { strokeStyle: "dashed" } : {}),
    };
  };
  const card = (key, ref, text, status) => {
    const lines = wrap(text, 40), height = lines.length * 18 * LINE + 28;
    add({ id: key, type: "rectangle", x: left, y, width: TEXT_WIDTH, height, text: lines.join("\n"), fontSize: 18, ...styled(status, ref) }, ref);
    y += height + 16;
  };

  free("title", `${plan.title} (v${version})`, 32, TEXT_WIDTH);
  if (plan.summary) free("summary", plan.summary, 18, TEXT_WIDTH);
  free("legend", `Green = new, yellow = changed, red = removed.${version > 1 ? ` Thick border = not the same as in v${version - 1}.` : ""}`, 16, TEXT_WIDTH, "#1971c2");

  for (const view of plan.views ?? []) {
    y += 40;
    free(`${view.id}-title`, view.title, 24, TEXT_WIDTH);
    y += 16;
    const nodes = view.nodes.map((node) => {
      const room = ROOM[SHAPES[node.kind ?? "service"].type];
      return { ...node, share: room.share, lines: wrap(node.label, room.wrap) };
    });
    const width = Math.max(180, ...nodes.map((n) => Math.ceil(Math.max(...n.lines.map((l) => l.length)) * 11 / n.share) + 40));
    const height = Math.max(70, ...nodes.map((n) => n.lines.length * 25 + 36));
    const edges = view.edges ?? [], rank = ranks(view.nodes, edges), rows = [];
    for (const node of nodes) (rows[rank.get(node.id)] ??= []).push(node);
    const label = Math.max(0, ...edges.map((edge) => edge.label.length * 9));
    const gap = Math.max(48, Math.min(200, label * 2 + 16 - width));
    const wide = Math.max(...rows.map((row) => row.length)) * (width + gap) - gap;
    const boxes = new Map();
    rows.forEach((row, i) => {
      const start = left + (Math.max(wide, TEXT_WIDTH) - (row.length * (width + gap) - gap)) / 2;
      row.forEach((node, j) => {
        const ref = `node:${view.id}/${node.id}`, box = { x: start + j * (width + gap), y: y + i * (height + ROW_GAP), width, height };
        const id = add({
          id: `${view.id}-n-${node.id}`, ...SHAPES[node.kind ?? "service"], ...box,
          text: node.lines.join("\n"), fontSize: 18,
          ...styled(node.status, ref),
        }, ref);
        boxes.set(node.id, { ...box, id, rank: i });
      });
    });
    let lane = Math.max(...[...boxes.values()].map((box) => box.x + box.width)), routed = 0;
    for (const edge of edges) {
      const ref = `arrow:${view.id}/${edge.from}>${edge.to}`, from = boxes.get(edge.from), to = boxes.get(edge.to);
      const blocked = to.rank <= from.rank || [...boxes.values()].some((box) => box !== from && box !== to && hits(centre(from), centre(to), box));
      let path = { x: 0, y: 0, startElementId: from.id, endElementId: to.id };
      if (blocked) {
        const half = (edge.label.length * 9) / 2;
        lane += half + 24;
        path = around(from, to, lane, (routed++ % 4) * 8);
        lane += half;
      }
      add({
        id: `${view.id}-e-${edge.from}--${edge.to}`, type: "arrow", ...path,
        text: edge.label, fontSize: 16, ...styled(edge.status, ref), backgroundColor: "transparent",
      }, ref);
    }
    y += rows.length * (height + ROW_GAP) - ROW_GAP;
  }

  const section = (key, title, items, draw) => {
    if (!items?.length) return;
    y += 40;
    free(`${key}-title`, title, 24, TEXT_WIDTH);
    items.forEach(draw);
  };
  section("decisions", "Decisions for you", plan.decisions, (d) => card(`d-${d.id}`, `decision:${d.id}`, `${d.question}\nOptions: ${d.options.join(" | ")}`));
  section("steps", "Steps", plan.steps, (s, i) => card(`s-${s.id}`, `step:${s.id}`, `${i + 1}. ${s.text}`));
  section("risks", "Risks", plan.risks, (r) => card(`r-${r.id}`, `risk:${r.id}`, r.text));

  return { elements, targets };
}

const quote = (text) => String(text).replace(/\n/g, "\n   ");

const drawnLines = (drawn) => drawn.map((el) => `- ${el.type} ${el.id} at (${Math.round(el.x)}, ${Math.round(el.y)})${el.text ? `: ${quote(el.text)}` : ""}`);

export function reviewText(state, drawn) {
  const out = [`# Review of "${state.title}" (v${state.version})`, "", `Plan file: ${state.planFile}`];
  const answered = (state.plan.decisions ?? []).filter((d) => state.answers[d.id]);
  if (answered.length) out.push("", "## Decisions", "", ...answered.map((d) => `- ${d.id}: ${d.question} -> ${state.answers[d.id]}`));
  if (state.comments.length) {
    out.push("", "## Comments", "");
    state.comments.forEach((c, i) => out.push(`${i + 1}. On ${c.name ? `${c.ref} (${c.name})` : "the whole plan"}: ${quote(c.text)}`));
  }
  if (drawn.length) {
    out.push("", "## Drawn on the board", "", "These elements appeared on the board after the plan opened. Run `herdr-draw describe` and `herdr-draw screenshot` to see them.", "",
      ...drawnLines(drawn));
  }
  out.push("", "## What to do", "",
    "1. Do not implement yet.",
    "2. Change the plan file to answer each decision and comment. Keep the same ids.",
    "3. Open the plan again. The user reviews the new version.", "");
  return out.join("\n");
}

export function approvalText(state, drawn) {
  const answers = (state.plan.decisions ?? []).map((d) => `${d.id} = ${state.answers[d.id]}`);
  const approved = `Plan "${state.title}" v${state.version} (${state.planFile}) is approved.${answers.length ? ` Decisions: ${answers.join("; ")}.` : ""} Go ahead and implement it, step by step.`;
  if (!drawn.length) return approved;
  return [approved, "", "These elements appeared on the board after the plan opened. Run `herdr-draw describe` and `herdr-draw screenshot` before you start.", "", ...drawnLines(drawn)].join("\n");
}

export function closedText(state) {
  return `The user closed plan "${state.title}" v${state.version} without a review. Do not implement it. Ask the user in the chat what to do next.`;
}
