// The statistics' charts as SVG paths: a minute, its newest second at the right edge.

import type { PanelChart, SeriesKey } from "@punktfunk/stream";

/** A chart's height, in the units of its `viewBox`. */
export const CHART_H = 34;
/** The seconds from one edge to the other. */
const SPAN = 60;
/** The mark at the foot of a second that lost frames. */
const LOST_H = 10;
/** The bands of a stack, from its foot up. */
const BANDS = [0.74, 0.52, 0.35, 0.22];
/** The line that counts, and one beside it. */
const STRONG = 0.9;
const DIM = 0.45;

/** One path. `white` is its share of white over the picture; an area fades out to the foot, and
 *  `lost` is red. */
export interface Mark {
  as: "area" | "line" | "dash" | "band" | "lost";
  d: string;
  white?: number;
}

type Point = [x: number, y: number];
type Points = (number | null)[];

/** How white the series `key` is, in its chart and in the key beside its row. */
export function whiteOf(chart: PanelChart, key: SeriesKey): number {
  if (chart.kind === "stack") return BANDS[Math.max(0, chart.series.findIndex((l) => l.key === key))] ?? BANDS.at(-1)!;
  return key === "presented" || key === "bitrate" || key === "gpu" ? STRONG : DIM;
}

/** What `chart` draws at `width`, the lowest first. Empty when nothing in it was measured. */
export function chartMarks({ kind, top, series }: PanelChart, width: number): Mark[] {
  const seconds = Math.max(0, ...series.map((l) => l.points.length));
  if (!series.some((l) => l.points.some((v) => v !== null))) return [];
  const step = width / (SPAN - 1);
  const x = (i: number) => width - (seconds - 1 - i) * step;
  const y = (v: number) => CHART_H - 1 - Math.min(1, Math.max(0, v / (top || 1))) * (CHART_H - 3);

  /** A line for each stretch without a gap. It reaches half a step past both its ends, so a
   *  second alone shows too. */
  const stretches = (points: Points): Point[][] => {
    const out: Point[][] = [];
    points.forEach((v, i) => {
      if (v === null) return;
      if (i === 0 || points[i - 1] === null) out.push([[x(i) - step / 2, y(v)]]);
      out.at(-1)!.push([x(i), y(v)]);
      if ((points[i + 1] ?? null) === null) out.at(-1)!.push([x(i) + step / 2, y(v)]);
    });
    return out;
  };

  if (kind === "stack") {
    /** The height of the lowest `n` bands. An unmeasured stage has none; a second without any
     *  stage is a gap. */
    const sums = (n: number): Points =>
      Array.from({ length: seconds }, (_, i) =>
        series.some((l) => (l.points[i] ?? null) !== null) ? series.slice(0, n).reduce((sum, l) => sum + (l.points[i] ?? 0), 0) : null,
      );
    return series.map((l, band) => {
      const foot = stretches(sums(band));
      const shapes = stretches(sums(band + 1)).map((edge, i) => path([...edge, ...foot[i]!.reverse()], true));
      return { as: "band", d: shapes.join(""), white: whiteOf({ kind, top, series }, l.key) };
    });
  }

  // The one that counts lies over the one beside it, on its own fill.
  const white = (key: SeriesKey) => whiteOf({ kind, top, series }, key);
  const lines = series.filter((l) => l.key !== "lost").sort((a, b) => white(a.key) - white(b.key));
  const marks: Mark[] = [];
  for (const { key, points } of lines) {
    if (key !== "presented" && key !== "bitrate") continue;
    const shapes = stretches(points).map((line) => path([...line, [line.at(-1)![0], CHART_H], [line[0]![0], CHART_H]], true));
    marks.push({ as: "area", d: shapes.join("") });
  }
  for (const { key, points } of lines) {
    const d = stretches(points).map((line) => path(line, false)).join("");
    marks.push({ as: key === "target" ? "dash" : "line", d, white: white(key) });
  }
  const second = width / SPAN;
  for (const { points } of series.filter((l) => l.key === "lost")) {
    const bars = points.map((v, i) => (v ? `M${at(width - (seconds - i) * second - 0.5)} ${CHART_H - 1}v${-LOST_H}h${at(second + 1)}v${LOST_H}z` : ""));
    marks.push({ as: "lost", d: bars.join("") });
  }
  return marks;
}

const at = (n: number) => Number(n.toFixed(2));
const path = (points: Point[], closed: boolean) => `M${points.map(([x, y]) => `${at(x)} ${at(y)}`).join("L")}${closed ? "z" : ""}`;
