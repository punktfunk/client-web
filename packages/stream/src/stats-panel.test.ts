// Punktfunk's `clients/shared/stats-panel-vectors.json`, read from the pinned checkout: the text
// `hud::encode_panel` writes. The Kotlin and Swift decoders replay the same file.

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedVectors } from "./checkout.testing.ts";
import { decodeStatsPanel, type StatsGrid, type StatsPanel } from "./stats-panel.ts";

const { cases } = sharedVectors("stats-panel-vectors.json") as { cases: { name: string; lines: string[] }[] };
const text = (name: string) => cases.find((c) => c.name === name)!.lines.map((l) => `${l}\n`).join("");
const decoded = (name: string) => decodeStatsPanel(text(name));

/** `panel` in the shared format, written back from what the decoder kept. */
function encode(panel: StatsPanel): string[] {
  const roles = ["primary", "detail", "muted", "warn"];
  const battery = panel.battery ? [`battery\t${panel.battery.percent}\t${panel.battery.low ? 1 : 0}`] : [];
  const notes = panel.notes.map((n) => `note\t${roles.indexOf(n.role)}\t${n.text}`);
  if (panel.kind === "chip") return ["chip", ...panel.fields.map((f) => `field\t${f}`), ...battery, ...notes];
  return [
    "grid",
    ...(panel.player === null ? [] : [`player\t${panel.player}`]),
    `mode\t${panel.mode}`,
    ...panel.facts.map((f) => `fact\t${f}`),
    ...(panel.preset === null ? [] : [`preset\t${panel.preset}`]),
    ...battery,
    ...panel.columns.flatMap((sections) => [
      "column",
      ...sections.flatMap((s) => [
        `section\t${s.title}\t${s.note}`,
        ...(s.chart ? [`chart\t${s.chart.kind}\t${s.chart.top}`] : []),
        ...(s.chart?.series ?? []).map((l) => `series\t${l.key}\t${l.points.map((p) => p ?? "-").join(" ")}`),
        ...s.rows.flatMap((r) => [
          `row\t${roles.indexOf(r.role)}\t${r.key ?? ""}\t${r.label}\t${r.value}\t${r.unit}`,
          ...r.pairs.map(([label, value]) => `pair\t${label}\t${value}`),
        ]),
      ]),
    ]),
    ...notes,
  ];
}

test("the stories draw the pinned commit's panels", () => {
  const copy = new URL("../../../apps/web/src/ui/stats-panel-vectors.json", import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(copy, "utf8")), sharedVectors("stats-panel-vectors.json"));
});

test("every shared panel is read whole", () => {
  assert.equal(cases.length, 5);
  for (const c of cases) {
    const panel = decodeStatsPanel(c.lines.map((l) => `${l}\n`).join(""));
    assert.ok(panel, c.name);
    assert.deepEqual(encode(panel), c.lines, c.name);
  }
});

test("what this build does not know is skipped", () => {
  const known = text("detailed-standard");
  const newer = known
    .replace("mode\t", "weather\tsunny\nmode\t")
    .replace("row\t0\t\tdecoded\t118\t\n", "row\t0\tdecoded\tdecoded\t118\t\tnew\n")
    .replace("series\tgpu\t", "series\tvram\t1 2 3\nseries\tgpu\t");
  assert.notEqual(newer, known);
  assert.deepEqual(decodeStatsPanel(newer), decoded("detailed-standard"));

  const other = decodeStatsPanel(known.replace("chart\tload\t", "chart\tpie\t")) as StatsGrid;
  assert.equal(other.columns[0]![1]!.chart, null, "a chart of another kind is left out with its series");
  assert.equal(other.columns[0]![1]!.rows.length, 2);
});

test("a host and network stage that share a figure keep their key", () => {
  const panel = decodeStatsPanel(text("detailed-advanced").replaceAll("\tnetwork\t", "\thost_network\t")) as StatsGrid;
  const latency = panel.columns[1]![0]!;
  assert.equal(latency.chart!.series[1]!.key, "host_network");
  assert.equal(latency.rows[2]!.key, "host_network");
});

test("a second without a figure is null, and only the last minute is kept", () => {
  const points = (field: string) => {
    const panel = decodeStatsPanel(text("detailed-standard").replace("series\tgpu\t97 97 97", `series\tgpu\t${field}`)) as StatsGrid;
    return panel.columns[0]![1]!.chart!.series[0]!.points;
  };
  assert.deepEqual(points("- 0 1.5"), [null, 0, 1.5]);
  assert.deepEqual(points(""), [null]);
  assert.deepEqual(points(Array.from({ length: 70 }, (_, i) => i).join(" ")), Array.from({ length: 60 }, (_, i) => i + 10));
});

test("a text that breaks the format is no panel", () => {
  const known = text("detailed-standard");
  for (const broken of [
    "",
    "table\n",
    "grid\nmode\t1\n",
    known.replace("column\n", ""),
    known.replace(/mode\t.*\n/, ""),
    known.replace("row\t0\t\tdecoded\t118\t\n", "row\t0\t\tdecoded\n"),
    known.replace("chart\tframes\t120", "chart\tframes\ttall"),
    known.replace("battery\t18\t1", "battery"),
    "chip\npair\ta\tb\n",
  ]) {
    assert.equal(decodeStatsPanel(broken), null, broken.slice(0, 40));
  }
});
