// Shared SVG charts (no libraries, no inline styles): grouped columns and horizontal bars.
// Every chart has a legend or value labels, a hover/focus tooltip and a "Show as table" view,
// so colour is never the only cue. Colours come from CSS classes (.mark-1, .mark-2).
import { h } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
export const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const k of kids.flat()) if (k !== null && k !== undefined) el.append(k);
  return el;
};

/** Bar with a 4px rounded data end; the baseline end stays square. */
export function barPath(x, y, w, hgt, horizontal = false) {
  const r = Math.min(4, horizontal ? hgt / 2 : w / 2, horizontal ? w : hgt);
  if (hgt <= 0 || w <= 0) return '';
  if (horizontal) return `M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${hgt - 2 * r}a${r},${r} 0 0 1 -${r},${r}h-${w - r}z`;
  return `M${x},${y + hgt}v-${hgt - r}a${r},${r} 0 0 1 ${r},-${r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${hgt - r}z`;
}
/** A whole-number tick step so the axis has 4 even ticks: 1, 2, 5, 10, 20, 50... */
export const niceStep = (max) => {
  const raw = Math.max(1, max / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};

/** Draw at the container's real width (so text keeps its size) and redraw when it changes. */
export function responsive(draw) {
  const host = h('div', { class: 'chart-host' });
  let last = 0;
  const render = () => {
    const w = Math.round(host.clientWidth);
    if (!w || Math.abs(w - last) < 4) return;
    last = w;
    host.replaceChildren(draw(w));
  };
  const ro = new ResizeObserver(() => requestAnimationFrame(render));
  ro.observe(host);
  return host;
}

export function tooltipHost() {
  const tip = h('div', { class: 'chart-tip', role: 'status', hidden: true });
  const show = (wrap, evt, lines) => {
    tip.replaceChildren(...lines.map((l, i) => h('div', { class: i ? '' : 'tip-title' }, l)));
    tip.hidden = false;
    const box = wrap.getBoundingClientRect();
    const x = Math.min(Math.max(evt.clientX - box.left + 12, 0), box.width - tip.offsetWidth);
    tip.style.left = `${x}px`;
    tip.style.top = `${Math.max(evt.clientY - box.top - tip.offsetHeight - 10, 0)}px`;
  };
  return { tip, show, hide: () => { tip.hidden = true; } };
}

export function tableView(caption, head, rows) {
  return h('details', { class: 'chart-table' },
    h('summary', {}, 'Show as table'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('caption', { class: 'sr-only' }, caption),
      h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i ? h('td', {}, String(c)) : h('th', { scope: 'row' }, String(c))))))))));
}

/**
 * Grouped columns, two series (slot 1 and slot 2) per item, with legend, hover tooltip and table.
 * series: [{ key, label }, { key, label }]; xLabel(item) for the axis; title(item) for the tooltip.
 */
export function groupedChart({ items, series, xLabel, title = xLabel, format = String, tick = format, caption, firstColumn = 'Period' }) {
  return h('div', {},
    h('div', { class: 'chart-legend' }, series.map((sr, i) => h('span', {}, h('i', { class: `key key-${i + 1}` }), sr.label))),
    responsive((width) => groupedSvg({ items, series, xLabel, title, format, tick, caption, W: width })),
    tableView(caption, [firstColumn, ...series.map((sr) => sr.label)], items.map((it) => [title(it), ...series.map((sr) => format(it[sr.key]))])));
}

function groupedSvg({ items, series, xLabel, title, format, tick, caption, W }) {

  const H = W < 500 ? 200 : 240; const B = 26; const T = 10;
  const step = niceStep(Math.max(1, ...items.flatMap((it) => series.map((sr) => it[sr.key]))));
  const max = step * 4;
  const L = Math.max(32, 8 + 7 * Math.max(...[0, 1, 2, 3, 4].map((i) => tick(step * i).length)));
  const plotW = W - L - 8; const plotH = H - B - T;
  const group = plotW / items.length;
  const gap = group < 10 ? 0.5 : 2; // many days on a small screen: thinner bars, no overlap
  const bw = Math.max(1, Math.min(22, group < 10 ? (group - 1.5) / 2 : (group - 10) / 2));
  const y = (v) => T + plotH - (v / max) * plotH;
  const { tip, show, hide } = tooltipHost();
  const wrap = h('div', { class: 'chart-wrap' });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart', role: 'group', 'aria-label': `${caption}, ${items.length} periods` });
  for (let i = 0; i <= 4; i += 1) {
    const v = step * i;
    svg.append(s('line', { x1: L, x2: W - 8, y1: y(v), y2: y(v), class: i ? 'grid' : 'axis' }),
      s('text', { x: L - 6, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, tick(v)));
  }
  const every = Math.ceil(items.length / Math.max(2, Math.floor(W / 80)));
  items.forEach((it, i) => {
    const gx = L + i * group + (group - (bw * 2 + gap)) / 2;
    const [a, b] = series.map((sr) => it[sr.key]);
    svg.append(
      s('path', { d: barPath(gx, y(a), bw, T + plotH - y(a)), class: 'mark-1' }),
      s('path', { d: barPath(gx + bw + gap, y(b), bw, T + plotH - y(b)), class: 'mark-2' }));
    // Count from the newest period backwards, so the latest is always labelled and spacing stays even.
    if ((items.length - 1 - i) % every === 0) svg.append(s('text', { x: L + i * group + group / 2, y: H - 8, class: 'tick', 'text-anchor': 'middle' }, xLabel(it)));
    // Hit target: the whole column, taller and wider than the bars.
    const lines = [title(it), ...series.map((sr) => `${sr.label}: ${format(it[sr.key])}`)];
    const hit = s('rect', { x: L + i * group, y: T, width: group, height: plotH, class: 'hit', tabindex: 0, role: 'img', 'aria-label': lines.join(', ') });
    hit.addEventListener('mousemove', (e) => show(wrap, e, lines));
    hit.addEventListener('focus', () => { const r = hit.getBoundingClientRect(); show(wrap, { clientX: r.left + r.width / 2, clientY: r.top + 20 }, lines); });
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('blur', hide);
    svg.append(hit);
  });
  wrap.append(svg, tip);
  return wrap;
}

/** Horizontal bars, one series (slot 1), value label at the end of each bar. Top 8 + "Others". */
export function hbarChart({ rows, value, label, format = String, caption, valueName }) {
  let data = rows.filter((r) => value(r) > 0);
  if (!data.length) return h('p', { class: 'muted small chart-empty' }, 'Nothing to show for this period.');
  data.sort((a, b) => value(b) - value(a));
  if (data.length > 8) {
    const rest = data.slice(7);
    data = [...data.slice(0, 7), { __other: true, name: `Others (${rest.length})`, __v: rest.reduce((a, r) => a + value(r), 0) }];
  }
  const val = (r) => (r.__other ? r.__v : value(r));
  const name = (r) => (r.__other ? r.name : label(r));
  return h('div', {}, responsive((W) => hbarSvg({ data, val, name, format, caption, valueName, W })),
    tableView(caption, ['Name', valueName], data.map((r) => [name(r), format(val(r))])));
}

function hbarSvg({ data, val, name, format, caption, valueName, W }) {
  const row = 32; const L = Math.min(150, Math.round(W * 0.34)); const R = 72; const H = data.length * row + 6;
  const maxChars = Math.max(8, Math.floor((L - 14) / 7.2));
  const max = Math.max(...data.map(val));
  const { tip, show, hide } = tooltipHost();
  const wrap = h('div', { class: 'chart-wrap' });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart', role: 'group', 'aria-label': caption });
  data.forEach((r, i) => {
    const yy = 3 + i * row;
    const bw = Math.max(2, ((W - L - R) * val(r)) / max);
    const n = name(r);
    svg.append(
      s('text', { x: L - 10, y: yy + row / 2 + 4, class: 'cat', 'text-anchor': 'end' }, n.length > maxChars ? `${n.slice(0, maxChars - 1)}…` : n),
      s('path', { d: barPath(L, yy + 7, bw, row - 14, true), class: 'mark-1' }),
      s('text', { x: L + bw + 8, y: yy + row / 2 + 4, class: 'val' }, format(val(r))));
    const lines = [n, `${valueName}: ${format(val(r))}`];
    const hit = s('rect', { x: 0, y: yy, width: W, height: row, class: 'hit', tabindex: 0, role: 'img', 'aria-label': `${n}: ${format(val(r))}` });
    hit.addEventListener('mousemove', (e) => show(wrap, e, lines));
    hit.addEventListener('focus', () => { const b = hit.getBoundingClientRect(); show(wrap, { clientX: b.left + L, clientY: b.top + 8 }, lines); });
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('blur', hide);
    svg.append(hit);
  });
  wrap.append(svg, tip);
  return wrap;
}
