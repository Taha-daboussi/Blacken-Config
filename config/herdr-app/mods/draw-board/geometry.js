const KAPPA = 0.5522847498;

export function pointsOf(el) {
  return (el.points ?? []).map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y]));
}

export const isLinear = (el) => el.type === "arrow" || el.type === "line";
export const isPath = (el) => isLinear(el) || el.type === "freedraw";

export function rawBounds(el) {
  if (isPath(el) && el.points?.length) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [x, y] of pointsOf(el)) {
      if (x < x1) x1 = x;
      if (y < y1) y1 = y;
      if (x > x2) x2 = x;
      if (y > y2) y2 = y;
    }
    return { x: el.x + x1, y: el.y + y1, w: x2 - x1, h: y2 - y1 };
  }
  return { x: el.x, y: el.y, w: el.width ?? 0, h: el.height ?? 0 };
}

function rotation(el) {
  const angle = el.angle ?? 0;
  if (!angle) return (x, y) => [x, y];
  const b = rawBounds(el), cx = b.x + b.w / 2, cy = b.y + b.h / 2, c = Math.cos(angle), s = Math.sin(angle);
  return (x, y) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

export function bounds(el) {
  const b = rawBounds(el);
  if (!el.angle) return b;
  const turn = rotation(el);
  const corners = [turn(b.x, b.y), turn(b.x + b.w, b.y), turn(b.x + b.w, b.y + b.h), turn(b.x, b.y + b.h)];
  const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function union(list) {
  if (!list.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const b of list) {
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function framed(el) {
  const line = bounds(el), text = el.label?.text ?? el.text;
  if (!isLinear(el) || !text) return line;
  const [x, y] = middleOf(el), wide = text.length * (el.fontSize ?? 20) * 0.55;
  return union([line, { x: x - wide / 2, y, w: wide, h: 0 }]);
}

export function frame(area, width) {
  const zoom = Math.max(0.6, Math.min(1, (width - 24) / Math.max(1, area.w)));
  return { zoom, pan: { x: Math.max(12, (width - area.w * zoom) / 2) - area.x * zoom, y: 96 - area.y * zoom } };
}

export const contains = (outer, inner) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

function smooth(points) {
  const out = [["M", ...points[0]]];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)];
    out.push(["C", b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]]);
  }
  return out;
}

const straight = (points) => points.map((p, i) => [i ? "L" : "M", ...p]);

function outline(el) {
  const { x, y, w, h } = rawBounds(el), r = x + w, b = y + h;
  if (el.type === "ellipse") {
    const cx = x + w / 2, cy = y + h / 2, kx = (w / 2) * KAPPA, ky = (h / 2) * KAPPA;
    return [["M", cx, y], ["C", cx + kx, y, r, cy - ky, r, cy], ["C", r, cy + ky, cx + kx, b, cx, b],
      ["C", cx - kx, b, x, cy + ky, x, cy], ["C", x, cy - ky, cx - kx, y, cx, y], ["Z"]];
  }
  if (el.type === "diamond") return [["M", x + w / 2, y], ["L", r, y + h / 2], ["L", x + w / 2, b], ["L", x, y + h / 2], ["Z"]];
  if (!el.roundness) return [["M", x, y], ["L", r, y], ["L", r, b], ["L", x, b], ["Z"]];
  const q = Math.min(32, Math.min(Math.abs(w), Math.abs(h)) * 0.25), k = q * (1 - KAPPA);
  return [["M", x + q, y], ["L", r - q, y], ["C", r - k, y, r, y + k, r, y + q], ["L", r, b - q], ["C", r, b - k, r - k, b, r - q, b],
    ["L", x + q, b], ["C", x + k, b, x, b - k, x, b - q], ["L", x, y + q], ["C", x, y + k, x + k, y, x + q, y], ["Z"]];
}

function arrowhead(kind, tip, from, length) {
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const at = (turn, size) => [tip[0] - size * Math.cos(angle + turn), tip[1] - size * Math.sin(angle + turn)];
  if (kind === "bar") {
    const nx = Math.sin(angle) * length * 0.4, ny = -Math.cos(angle) * length * 0.4;
    return { commands: [["M", tip[0] + nx, tip[1] + ny], ["L", tip[0] - nx, tip[1] - ny]] };
  }
  if (kind === "arrow") return { commands: [["M", ...at(0.38, length)], ["L", ...tip], ["L", ...at(-0.38, length)]] };
  if (kind.startsWith("dot") || kind.startsWith("circle")) {
    const size = length * 0.5, c = at(0, size / 2);
    return { commands: outline({ type: "ellipse", x: c[0] - size / 2, y: c[1] - size / 2, width: size, height: size }), filled: !kind.endsWith("outline") };
  }
  return { commands: [["M", ...tip], ["L", ...at(0.42, length)], ["L", ...at(-0.42, length)], ["Z"]], filled: !kind.endsWith("outline") };
}

export function shapesOf(el) {
  const turn = rotation(el);
  const place = (commands) => commands.map(([op, ...n]) => {
    const out = [op];
    for (let i = 0; i < n.length; i += 2) out.push(...turn(n[i], n[i + 1]));
    return out;
  });
  if (!isPath(el)) return [{ commands: place(outline(el)), closed: true }];
  const points = pointsOf(el).map(([x, y]) => [el.x + x, el.y + y]);
  if (!points.length) return [];
  if (points.length === 1) points.push([points[0][0] + 0.1, points[0][1] + 0.1]);
  const first = points[0], last = points[points.length - 1];
  const closed = points.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 2;
  const curved = el.type === "freedraw" || (el.roundness && !el.elbowed && points.length > 2);
  const shapes = [{ commands: place(curved ? smooth(points) : straight(points)), closed }];
  if (isLinear(el)) {
    let total = 0;
    for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    const length = Math.min(12 + (el.strokeWidth ?? 2) * 3, total / 2);
    const end = el.endArrowhead === undefined ? (el.type === "arrow" ? "arrow" : null) : el.endArrowhead;
    for (const [kind, tip, from] of [[end, last, points[points.length - 2]], [el.startArrowhead, first, points[1]]]) {
      if (!kind || length < 1) continue;
      const head = arrowhead(kind, tip, from, length);
      shapes.push({ commands: place(head.commands), head: true, filled: head.filled });
    }
  }
  return shapes;
}

export function middleOf(el) {
  if (!isPath(el) || !el.points?.length) {
    const b = rawBounds(el);
    return [b.x + b.w / 2, b.y + b.h / 2];
  }
  const points = pointsOf(el), i = (points.length - 1) / 2, a = points[Math.floor(i)], b = points[Math.ceil(i)];
  return [el.x + (a[0] + b[0]) / 2, el.y + (a[1] + b[1]) / 2];
}

function segmentDistance(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len)) : 0;
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

function flatten(commands) {
  const out = [];
  let at = null;
  for (const [op, ...n] of commands) {
    if (op === "Z") out.push(out[0]);
    else if (op === "C") {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8, u = 1 - t;
        out.push([u * u * u * at[0] + 3 * u * u * t * n[0] + 3 * u * t * t * n[2] + t * t * t * n[4],
          u * u * u * at[1] + 3 * u * u * t * n[1] + 3 * u * t * t * n[3] + t * t * t * n[5]]);
      }
      at = [n[4], n[5]];
    } else out.push((at = [n[0], n[1]]));
  }
  return out;
}

function inside(px, py, polygon) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

export const isFilled = (el) => !!el.backgroundColor && el.backgroundColor !== "transparent";

export function hits(el, x, y, slack, solid = false) {
  const b = bounds(el), pad = slack + (el.strokeWidth ?? 2) / 2;
  if (x < b.x - pad || y < b.y - pad || x > b.x + b.w + pad || y > b.y + b.h + pad) return false;
  if (el.type === "text" || el.type === "image") return true;
  const line = flatten(shapesOf(el)[0]?.commands ?? []);
  if (!isPath(el) && (solid || isFilled(el) || el.label?.text) && inside(x, y, line)) return true;
  for (let i = 1; i < line.length; i++) if (segmentDistance(x, y, line[i - 1], line[i]) <= pad) return true;
  return false;
}

export function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length), stack = [[0, points.length - 1]];
  keep[0] = keep[points.length - 1] = 1;
  while (stack.length) {
    const [from, to] = stack.pop();
    let best = 0, at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(points[i][0], points[i][1], points[from], points[to]);
      if (d > best) { best = d; at = i; }
    }
    if (best > tolerance) { keep[at] = 1; stack.push([from, at], [at, to]); }
  }
  return points.filter((_p, i) => keep[i]);
}

export function resized(el, from, to) {
  const sx = from.w ? to.w / from.w : 1, sy = from.h ? to.h / from.h : 1;
  const next = { ...el, x: to.x + (el.x - from.x) * sx, y: to.y + (el.y - from.y) * sy, width: (el.width ?? 0) * sx, height: (el.height ?? 0) * sy };
  if (el.points) next.points = pointsOf(el).map(([x, y]) => [x * sx, y * sy]);
  if (el.type === "text") {
    next.fontSize = Math.max(4, (el.fontSize ?? 20) * sy);
    next.width = (el.width ?? 0) * (next.fontSize / (el.fontSize ?? 20));
  }
  return next;
}
