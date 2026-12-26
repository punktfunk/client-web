// The statistics over a stream, as the core lays them out (`StatsPanel`): every word, number, row
// and series is the core's. Normal and Detailed are one plate with a head, three columns and a
// foot of sentences; Compact is a capsule. 1 rem is 16 units of the design.

import type { HudCorner, HudLine, PanelChart, PanelRow, PanelSection, StatsChip, StatsGrid, StatsPanel } from "@punktfunk/stream";
import { cn } from "@unom/ui/lib/utils";
import { type JSX, useId, useLayoutEffect, useRef } from "react";
import { m } from "../paraglide/messages.js";
import { CHART_H, chartMarks, whiteOf } from "./stats-chart.ts";

/** The least widths of the frames, latency and link columns, in design units. A longer language
 *  widens a column; a value, whose cell has room for three digits, does not. */
const NORMAL = [85, 99, 114];
const DETAILED = [150, 190, 170];

const PLATE = "bg-black/62 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.22)]";
/** The core's red for a figure or a sentence that warns. */
const WARN = "text-[#ff938a]";
const inkOf = (role: HudLine["role"], ink: string) => (role === "warn" ? WARN : ink);

/** Where each corner puts the panel, and the edge it shrinks towards. A sentence beside the
 *  capsule stands on the side away from the screen's edge. */
const CORNER_CLASS: Record<HudCorner, { room: string; panel: string }> = {
  topLeading: { room: "items-start justify-start", panel: "origin-top-left flex-col items-start" },
  topTrailing: { room: "items-start justify-end", panel: "origin-top-right flex-col items-end" },
  bottomLeading: { room: "items-end justify-start", panel: "origin-bottom-left flex-col-reverse items-start" },
  bottomTrailing: { room: "items-end justify-end", panel: "origin-bottom-right flex-col-reverse items-end" },
};

/** `panel` in its corner of the box around it, at `scale` times its size, or as large as fits.
 *  `browser` says what only a browser measures; Detailed shows it. */
export function StatsOverlay({ panel, corner, scale, browser }: { panel: StatsPanel; corner: HudCorner; scale: number; browser: string }): JSX.Element {
  const room = useRef<HTMLDivElement>(null);
  const detailed = panel.kind === "grid" && panel.columns.flat().some((s) => s.chart);
  const tier = panel.kind === "chip" ? "compact" : detailed ? "detailed" : "normal";
  // A transform, so that a smaller panel wraps and rounds nothing differently.
  useLayoutEffect(() => {
    const box = room.current!;
    const shown = box.firstElementChild as HTMLElement;
    const seen = new ResizeObserver(() => {
      const fit = Math.min(scale, box.clientWidth / shown.offsetWidth, box.clientHeight / shown.offsetHeight);
      shown.style.transform = `scale(${fit})`;
    });
    seen.observe(box);
    seen.observe(shown);
    return () => seen.disconnect();
  }, [scale, tier]);
  // What goes from one second to the next leaves its room empty, so the panel keeps its size until
  // the tier is another and its elements are new.
  useLayoutEffect(() => {
    const kept = [...room.current!.querySelectorAll<HTMLElement>("[data-keep]")];
    const sizes = kept.map((el) => [el.offsetWidth, el.offsetHeight] as const);
    // Text in the stand-in font, while Geist loads, has another width.
    if (document.fonts.status === "loading") return;
    kept.forEach((el, i) => {
      el.style.minWidth = `${sizes[i]![0]}px`;
      el.style.minHeight = `${sizes[i]![1]}px`;
    });
  });
  return (
    <div ref={room} className={cn("flex size-full", CORNER_CLASS[corner].room)}>
      <section
        key={tier}
        aria-label={m.browser_stats_a11y()}
        className={cn("flex shrink-0 gap-2 text-white/92 tabular-nums", CORNER_CLASS[corner].panel)}
      >
        {panel.kind === "chip" ? <Capsule chip={panel} /> : <Plate grid={panel} detailed={detailed} browser={browser} />}
      </section>
    </div>
  );
}

function Capsule({ chip }: { chip: StatsChip }): JSX.Element {
  return (
    <>
      <div data-keep className={cn("flex h-8.5 items-center justify-center rounded-full px-3.5 text-sm font-medium whitespace-nowrap", PLATE)}>
        {chip.fields.map((field, i) => (
          // Fields have no identity beyond their place in the line.
          <span key={i}>
            {i > 0 && <span className="mx-1.5 text-white/55">·</span>}
            {field}
          </span>
        ))}
        {chip.battery && <Battery {...chip.battery} className="ml-2.5" />}
      </div>
      {chip.notes.length > 0 && (
        <div className={cn("max-w-86 rounded-[0.875rem] p-3", PLATE)}>
          <Notes lines={chip.notes} />
        </div>
      )}
    </>
  );
}

function Plate({ grid, detailed, browser }: { grid: StatsGrid; detailed: boolean; browser: string }): JSX.Element {
  const notes: HudLine[] = detailed && browser ? [{ role: "muted", text: browser }, ...grid.notes] : grid.notes;
  return (
    <div className={cn("flex flex-col rounded-[0.875rem] p-3", PLATE)}>
      <div data-keep className="flex items-center justify-between gap-7 text-[0.8125rem] leading-4.5 font-medium whitespace-nowrap">
        <span>
          {grid.player && `${grid.player} · `}
          {grid.mode}
          <span className="text-white/70">{grid.facts.map((fact) => ` · ${fact}`)}</span>
        </span>
        <span className="flex items-center gap-3 text-xs leading-4.5 font-normal">
          {grid.preset && <span className="text-white/55">{grid.preset}</span>}
          {grid.battery && <Battery {...grid.battery} />}
        </span>
      </div>
      <Rule />
      <div className="flex items-start gap-7">
        {grid.columns.map((sections, i) => (
          // Columns and sections have no identity beyond their place.
          <div key={i} data-keep className="flex flex-col gap-2.5" style={{ minWidth: `${(detailed ? DETAILED : NORMAL)[i]! / 16}rem` }}>
            {sections.map((section, j) => (
              <Section key={j} section={section} detailed={detailed} width={DETAILED[i]!} />
            ))}
          </div>
        ))}
      </div>
      {/* Sentences wrap to the plate's width and never widen it. */}
      <div data-keep>
        {notes.length > 0 && (
          <div className="w-0 min-w-full">
            <Rule />
            <Notes lines={notes} />
          </div>
        )}
      </div>
    </div>
  );
}

const Rule = () => <div className="-mx-3 my-2 h-px bg-white/12" />;

const Notes = ({ lines }: { lines: HudLine[] }) =>
  lines.map((line, i) => (
    <p key={i} className={cn("text-xs leading-4.25", inkOf(line.role, "text-white/70"))}>{line.text}</p>
  ));

/** A caption, the chart, and rows whose numbers end at one edge. In Detailed that is the column's
 *  own, and a key leads each label. */
function Section({ section, detailed, width }: { section: PanelSection; detailed: boolean; width: number }): JSX.Element {
  const unit = section.rows.some((row) => row.unit) ? "max-content" : "";
  return (
    <div data-keep className="whitespace-nowrap">
      <div className="text-xs leading-4.5 font-semibold text-white/55">
        {section.title}
        {section.note && <span className="font-normal"> · {section.note}</span>}
      </div>
      {section.chart && <Chart chart={section.chart} width={width} />}
      <div
        className="grid items-center justify-start gap-x-1.5"
        style={{ gridTemplateColumns: `${detailed ? "0.5rem 1fr" : "max-content"} max-content ${unit}` }}
      >
        {section.rows.map((row, i) => (
          <Row key={i} row={row} chart={section.chart} detailed={detailed} />
        ))}
      </div>
    </div>
  );
}

function Row({ row, chart, detailed }: { row: PanelRow; chart: PanelChart | null; detailed: boolean }): JSX.Element {
  return (
    <>
      {detailed && (row.key && chart ? <Key chart={chart} series={row.key} /> : <span />)}
      <span className={cn("text-xs leading-4.5 text-white/70", detailed ? "col-start-2 pr-1.5" : "col-start-1")}>{row.label}</span>
      <span
        // The room of three digits before the point, whatever the figure is.
        data-room={row.value + "0".repeat(Math.max(0, 3 - (row.value.split(".")[0]!.match(/\d/g)?.length ?? 0)))}
        className={cn(
          "text-right text-[0.8125rem] leading-4.5 font-medium before:invisible before:block before:h-0 before:content-[attr(data-room)]",
          detailed ? "col-start-3" : "col-start-2",
          inkOf(row.role, ""),
        )}
      >
        {row.value}
      </span>
      {row.unit && <span className="text-xs leading-4.5 text-white/55">{row.unit}</span>}
      {row.pairs.length > 0 && (
        // As wide as the column is without it.
        <div className={cn("flex w-0 min-w-full flex-wrap gap-x-3 pb-0.5 text-xs leading-4.25", detailed ? "col-[2/-1]" : "col-span-full")}>
          {row.pairs.map(([label, value], i) => (
            <span key={i} className="text-white/55">
              {label} <span className="font-medium text-white/70">{value}</span>
            </span>
          ))}
        </div>
      )}
    </>
  );
}

/** The mark of a series beside the row that names it: its ink, and for the target its dashes. */
function Key({ chart, series }: { chart: PanelChart; series: NonNullable<PanelRow["key"]> }): JSX.Element {
  if (series === "target") return <span className="border-t border-dashed border-white/60" />;
  const ink = series === "lost" ? "#ff938a" : `rgb(255 255 255 / ${whiteOf(chart, series)})`;
  return <span className="size-2 rounded-[0.125rem]" style={{ background: ink }} />;
}

/** The figures are in the rows, so a reader skips the picture of them. */
function Chart({ chart, width }: { chart: PanelChart; width: number }): JSX.Element {
  const fade = useId();
  const marks = chartMarks(chart, width);
  const line = { fill: "none", stroke: "#fff", strokeWidth: 1.25, strokeLinejoin: "round" } as const;
  return (
    // A column that a longer language made wider stretches the chart by as much.
    <svg aria-hidden="true" viewBox={`0 0 ${width} ${CHART_H}`} preserveAspectRatio="none" className="mt-0.75 mb-1.25 block h-8.5 w-0 min-w-full">
      <linearGradient id={fade} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={CHART_H}>
        <stop stopColor="#fff" stopOpacity="0.18" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      {marks.map(({ as, d, white }, i) => {
        if (as === "area") return <path key={i} d={d} fill={`url(#${fade})`} />;
        if (as === "band") return <path key={i} d={d} fill="#fff" fillOpacity={white} />;
        if (as === "lost") return <path key={i} d={d} fill="#ff938a" />;
        if (as === "dash") return <path key={i} d={d} {...line} strokeWidth={1} strokeDasharray="3 3" strokeOpacity={white} />;
        return <path key={i} d={d} {...line} strokeOpacity={white} />;
      })}
      {marks.length > 0 && <rect y={CHART_H - 1} width={width} height="1" fill="#fff" fillOpacity="0.16" />}
    </svg>
  );
}

/** A cell with a bar for each quarter begun, and its percent. Red once the core calls it low. */
function Battery({ percent, low, className }: { percent: number; low: boolean; className?: string }): JSX.Element {
  const bar = (15.48 - 3.2) / 4;
  return (
    <span
      role="img"
      aria-label={m.overlay_battery({ value: `${percent}%` })}
      className={cn("flex items-center gap-1.5 text-xs font-normal", low ? "text-[#ed4f47]" : "text-white/70", className)}
    >
      <svg viewBox="-0.6 -0.6 20 10.2" className="h-2.5 w-5" fill="currentColor">
        <rect width="15.48" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
        <rect x="16.98" y="2.52" width="1.8" height="3.96" rx="0.9" />
        {Array.from({ length: Math.min(4, Math.ceil(percent / 25)) }, (_, i) => (
          <rect key={i} x={2 + i * bar} y="1.6" width={bar - 0.8} height="5.8" />
        ))}
      </svg>
      {percent} %
    </span>
  );
}
