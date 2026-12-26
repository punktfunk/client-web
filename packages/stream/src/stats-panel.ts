// The statistics overlay as punktfunk-core lays it out, decoded from the text `_pf_hud_panel`
// hands over. The format is the comment of `hud::encode_panel` in that crate. Every word and
// number is ready to draw, in the page's language.

const ROLES = ["primary", "detail", "muted", "warn"] as const;
const KINDS = ["frames", "stack", "link", "load"] as const;
const KEYS = [
  "received", "presented", "host", "network", "host_network", "decode", "display", "bitrate", "target", "lost", "gpu", "cpu",
] as const;

/** The most points a chart draws, one a second. */
const CHART_SPAN = 60;

export type HudRole = (typeof ROLES)[number];
/** A figure a chart draws, which a row can name. */
export type SeriesKey = (typeof KEYS)[number];

/** A whole sentence, such as a warning. */
export interface HudLine {
  role: HudRole;
  text: string;
}

export interface PanelChart {
  kind: (typeof KINDS)[number];
  /** The value at the chart's upper edge. */
  top: number;
  /** One point a second, the newest last; `null` was not measured. A stack's first series is the
   *  lowest. */
  series: { key: SeriesKey; points: (number | null)[] }[];
}

export interface PanelRow {
  label: string;
  value: string;
  /** Empty where the section's note carries it. */
  unit: string;
  role: HudRole;
  /** The series of the section's chart that this row names. */
  key: SeriesKey | null;
  /** Label and value of each figure that belongs to this row. */
  pairs: [string, string][];
}

export interface PanelSection {
  title: string;
  /** Follows the title: the unit the rows share, or what the figures are. */
  note: string;
  chart: PanelChart | null;
  rows: PanelRow[];
}

interface Common {
  /** Set only while the device runs on its battery. */
  battery: { percent: number; low: boolean } | null;
  notes: HudLine[];
}

/** Compact: one line of fields. */
export interface StatsChip extends Common {
  kind: "chip";
  fields: string[];
}

/** Normal and Detailed. `columns` are three, left to right: frames, latency, link. A column can
 *  be empty. */
export interface StatsGrid extends Common {
  kind: "grid";
  player: string | null;
  mode: string;
  facts: string[];
  preset: string | null;
  columns: PanelSection[][];
}

export type StatsPanel = StatsChip | StatsGrid;

/** The panel in `encoded`, or `null` for a text that breaks the format. A record, a chart kind,
 *  a series and a field this build does not know are skipped. */
export function decodeStatsPanel(encoded: string): StatsPanel | null {
  try {
    return decode(encoded.split("\n").map((line) => line.split("\t")));
  } catch {
    return null;
  }
}

function decode(records: string[][]): StatsPanel | null {
  const [form] = need(records[0]);
  const texts = (tag: string) => records.filter((r) => r[0] === tag).map((r) => need(r[1]));
  let battery: Common["battery"] = null;
  const notes: HudLine[] = [];
  const columns: PanelSection[][] = [];
  for (const [tag, a, b, c, d, e] of records) {
    // What a record belongs to is the last one of the kind above it.
    const section = columns.at(-1)?.at(-1);
    if (tag === "battery") battery = { percent: number(a), low: need(b) === "1" };
    else if (tag === "note") notes.push({ role: role(a), text: need(b) });
    else if (tag === "column") columns.push([]);
    else if (tag === "section") need(columns.at(-1)).push({ title: need(a), note: need(b), chart: null, rows: [] });
    else if (tag === "chart") {
      const kind = KINDS.find((k) => k === a);
      need(section).chart = kind ? { kind, top: number(b), series: [] } : null;
    } else if (tag === "series") {
      const key = KEYS.find((k) => k === a);
      if (key) need(section).chart?.series.push({ key, points: need(b).split(" ").map(point).slice(-CHART_SPAN) });
    } else if (tag === "row") {
      const key = KEYS.find((k) => k === b) ?? null;
      need(section).rows.push({ role: role(a), key, label: need(c), value: need(d), unit: need(e), pairs: [] });
    } else if (tag === "pair") need(section?.rows.at(-1)).pairs.push([need(a), need(b)]);
  }
  if (form === "chip") return { kind: form, fields: texts("field"), battery, notes };
  if (form !== "grid" || columns.length !== 3) return null;
  const [player = null] = texts("player");
  const [preset = null] = texts("preset");
  return { kind: form, player, mode: need(texts("mode")[0]), facts: texts("fact"), preset, battery, columns, notes };
}

function need<T>(field: T | undefined): T {
  if (field === undefined) throw new Error("a field is missing");
  return field;
}

const number = (field: string | undefined): number => need(point(need(field)) ?? undefined);

/** `-` and anything else that is no number is a second without a figure. */
const point = (text: string): number | null => (text.trim() && Number.isFinite(Number(text)) ? Number(text) : null);

const role = (field: string | undefined): HudRole => ROLES[number(field)] ?? "primary";
