import { test } from "node:test";
import assert from "node:assert/strict";
import type { PanelChart } from "@punktfunk/stream";
import { chartMarks } from "./stats-chart.ts";

/** At this width a second is 1 wide in a line, and the newest is at 59. */
const WIDTH = 59;
const marks = (chart: PanelChart) => chartMarks(chart, WIDTH).map((m) => [m.as, m.d]);

test("a second that was not measured is a gap, and one alone still shows", () => {
  const points = [100, 100, null, 0, null];
  assert.deepEqual(marks({ kind: "load", top: 100, series: [{ key: "gpu", points }] }), [
    ["line", "M54.5 2L55 2L56 2L56.5 2M57.5 33L58 33L58.5 33"],
  ]);
});

test("a stack stands on the stages below it, one without a figure flat", () => {
  const series: PanelChart["series"] = [
    { key: "host", points: [31, 0] },
    { key: "decode", points: [null, 31] },
  ];
  assert.deepEqual(marks({ kind: "stack", top: 62, series }), [
    ["band", "M57.5 17.5L58 17.5L59 33L59.5 33L59.5 33L59 33L58 33L57.5 33z"],
    ["band", "M57.5 17.5L58 17.5L59 17.5L59.5 17.5L59.5 33L59 33L58 17.5L57.5 17.5z"],
  ]);
});

test("the link's rate lies over its target, and a lost frame is marked at the foot", () => {
  const series: PanelChart["series"] = [
    { key: "bitrate", points: [50, 50] },
    { key: "target", points: [50, 50] },
    { key: "lost", points: [0, 2] },
  ];
  assert.deepEqual(marks({ kind: "link", top: 100, series }).map(([as]) => as), ["area", "dash", "line", "lost"]);
  assert.equal(marks({ kind: "link", top: 100, series }).at(-1)![1], "M57.52 33v-10h1.98v10z");
});

test("a chart in which nothing was measured draws nothing", () => {
  assert.deepEqual(marks({ kind: "frames", top: 120, series: [{ key: "presented", points: [null, null] }] }), []);
  assert.deepEqual(marks({ kind: "frames", top: 120, series: [] }), []);
});
