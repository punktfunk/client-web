// The Library tab: one host's titles at a time — a shelf — as the macOS client lays them out.
// The title this device left running leads, then a row of every paired host's desktop, then the
// shelf's posters with a search that filters as it is typed. On a couch the running title is a card
// in the desktops' row, so the posters start higher. The arrow keys walk between tiles: a
// grid someone can only tab through one tile at a time is not really a grid. The shelf's titles
// as last read stay up while its host reconnects.

import { type LibraryEntry, tileMeta } from "@punktfunk/stream";
import { cn } from "@unom/ui/lib/utils";
import { CircleX, EyeOff, Monitor, Search, Server } from "lucide-react";
import { motion } from "motion/react";
import {
  type FocusEvent,
  type JSX,
  type KeyboardEvent,
  memo,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { ROW, ROW_GAP, Stagger, staggerProps } from "@/components/stagger";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { m } from "../paraglide/messages.js";
import { useForm } from "./form.ts";
import { Body, PageHead } from "./frame.tsx";
import { keepRows, type Rows, rowsInView, rowsToMount, tileFor } from "./grid-window.ts";
import { Empty, ErrorLine, labelOf, Loading, status } from "./pieces.tsx";
import type { Actions, HostCard, Screen } from "./types.ts";

type LibraryScreen = Extract<Screen, { kind: "library" }>;

/** The stagger between posters, as the console's library has it: a shelf enters in under a
 *  second, not one tile a beat. */
const TILE_GAP = 0.012;
/** The tiles a grid mounts to be measured by. In full paint they are also the ones that enter one
 *  after another, so they fill a tall window. Light paint has no entrance, and one tile will do. */
const FIRST_TILES = { full: 72, light: 1 };
const TILE = { from: { opacity: 0, y: 12 }, enter: { opacity: 1, y: 0 } };
/** Drawn as an entrance leaves it, with everything inside. The grid's own entrance is over by the
 *  time a tile scrolls in, and nothing would move the tile's button off its first frame. */
const SETTLED = { initial: false, animate: "enter" } as const;
const TAP = { scale: 0.97 };

export function Library({ screen, actions }: { screen: LibraryScreen; actions: Actions }): JSX.Element {
  const [query, setQuery] = useState("");
  const couch = useForm().scale === "couch";
  if (screen.origin === null) {
    return (
      <Body>
        <PageHead title={m.lib_title()} />
        <Empty title={m.lib_no_host_title()}>
          <p>{m.lib_no_host_body()}</p>
          <Button size="sm" onClick={() => actions.navigate("hosts")}>{m.lib_no_host_show_hosts()}</Button>
        </Empty>
      </Body>
    );
  }
  const origin = screen.origin;
  const q = query.trim().toLowerCase();
  const shown = q ? screen.entries.filter((e) => e.title.toLowerCase().includes(q)) : screen.entries;
  const resume = shown.filter((e) => e.id === screen.resume?.id);
  const sub = screen.running
    ? m.browser_lib_running_now({ title: screen.running })
    : screen.entries.length
      ? m.lib_collection_titles({ count: screen.entries.length })
      : undefined;
  return (
    <Body>
      {screen.tools && <HostSheet host={screen.host ?? ""} tools={screen.tools} actions={actions} />}
      {screen.hidden && <HiddenSheet hidden={screen.hidden} actions={actions} />}
      <PageHead
        title={
          <span className="flex items-center gap-3">
            {screen.host ?? m.lib_title()}
            {screen.busy && screen.entries.length > 0 && <Spinner className="size-4" />}
          </span>
        }
        sub={sub}
      >
        {screen.endable && screen.running && <EndGame onEnd={() => actions.endGame()} />}
        {screen.hide && (
          <Button size="sm" variant="ghost" onClick={() => actions.openHidden(true)}>
            <EyeOff className="size-4" />
            {m.lib_hidden_for({ name: screen.hide.name })}
          </Button>
        )}
        {!screen.offline && (
          <Button size="icon" variant="ghost" aria-label={m.browser_host_actions()} title={m.browser_host_actions()} onClick={() => actions.openTools(true)}>
            <Server className="size-4" />
          </Button>
        )}
      </PageHead>

      {screen.notice && <p role="status" className="text-sm text-muted-foreground">{screen.notice}</p>}

      {screen.shelves.length > 1 && <ShelfSwitcher shelves={screen.shelves} current={origin} actions={actions} />}

      {/* On a couch the running title and the desktops share one row, so the first screen shows a
          whole row of games under them. */}
      <div className={couch ? "flex gap-card" : "contents"}>
        {resume.length > 0 && (
          <section aria-label={m.lib_badge_running()} data-autofocus className="flex flex-col gap-3">
            <h2 className="text-xs font-medium text-muted-foreground">{m.lib_badge_running()}</h2>
            {couch ? (
              resume.map((e) => <RunningCard key={e.id} entry={e} art={screen.art.get(e.id)} actions={actions} />)
            ) : (
              <Grid entries={resume} screen={screen} actions={actions} />
            )}
          </section>
        )}

        <section aria-label={m.lib_section_desktops()} className={cn("flex flex-col gap-3", couch && "min-w-0 flex-1")}>
          <h2 className="text-xs font-medium text-muted-foreground">{m.lib_section_desktops()}</h2>
          {/* A scroller clips everything past its box, rings and shadows included, so the row is
              padded out to the page's gutters and back in again: it bleeds to the page's edge, as
              the macOS shelf does, and nothing a card draws outside itself is cut off. On a couch
              the running title stands beside it, so it bleeds as far as a focus ring needs. */}
          <Stagger
            gap={ROW_GAP}
            data-autofocus
            className={cn("-my-6 flex snap-x gap-3 overflow-x-auto py-6", couch ? "-mx-3 px-3" : "-mx-4 px-4 sm:-mx-10 sm:px-10")}
          >
            {screen.shelves.map((h) => (
              <DesktopTile key={h.origin} host={h} onPlay={() => actions.streamDesktop(h.origin)} />
            ))}
          </Stagger>
        </section>
      </div>

      <section aria-label={m.lib_section_games()} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xs font-medium text-muted-foreground">{m.lib_section_games()}</h2>
          {screen.entries.length > 0 && (
            <label className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                type="search"
                placeholder={m.lib_search_titles()}
                aria-label={m.browser_lib_search_a11y()}
                className="pl-9"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
            </label>
          )}
        </div>
        {screen.error && <ErrorLine text={screen.error} />}
        {screen.entries.length === 0 ? (
          screen.busy ? (
            <Loading label={m.lib_loading()} />
          ) : screen.offline ? (
            <Empty title={screen.host ? m.browser_lib_not_connected({ host: screen.host }) : m.browser_lib_not_connected_this_host()}>
              <Button size="sm" onClick={() => actions.browse(origin)}>{m.common_connect()}</Button>
            </Empty>
          ) : screen.error ? null : (
            <Empty>{m.lib_empty()}</Empty>
          )
        ) : shown.length === 0 ? (
          <Empty>{m.lib_no_match_body({ query })}</Empty>
        ) : (
          <Grid entries={shown} screen={screen} actions={actions} />
        )}
      </section>
    </Body>
  );
}

/** Which paired host's titles to show. Chips, as the macOS client's shelf filter: buttons in a
 *  group, the current one pressed. */
function ShelfSwitcher({ shelves, current, actions }: { shelves: HostCard[]; current: string; actions: Actions }): JSX.Element {
  return (
    <Stagger gap={0.04} role="group" aria-label={m.lib_heading_host()} className="flex flex-wrap gap-2">
      {shelves.map((h) => {
        const on = h.origin === current;
        return (
          <motion.button
            key={h.origin}
            type="button"
            variants={ROW}
            whileTap={TAP}
            aria-pressed={on}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              on ? "border-primary/60 bg-primary/15 font-medium text-foreground" : "border-border text-muted-foreground hover:bg-primary/10 hover:text-foreground",
            )}
            onClick={() => !on && actions.browse(h.origin)}
          >
            <span className={cn("size-2 rounded-full", status(h).dot)} aria-hidden="true" />
            {labelOf(h)}
          </motion.button>
        );
      })}
    </Stagger>
  );
}

/** One host's desktop, streamed in a click. */
function DesktopTile({ host, onPlay }: { host: HostCard; onPlay: () => void }): JSX.Element {
  const state = status(host);
  return (
    <Card asChild interactive className="w-48! shrink-0 snap-start gap-3 p-4 text-left">
      <button type="button" onClick={onPlay} aria-label={m.lib_desktop_stream_host({ host: labelOf(host) })}>
        <span className="flex items-center justify-between">
          <Monitor className="size-5 text-primary" aria-hidden="true" />
          <span className={cn("size-2 rounded-full", state.dot)} title={state.text} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{labelOf(host)}</span>
          <span className="block text-xs text-muted-foreground">{m.lib_desktop()}</span>
        </span>
      </button>
    </Card>
  );
}

/** The running title on a couch: a card as low as the desktops beside it, its cover at one end.
 *  Hiding the title stays with its tile among the games. */
function RunningCard({ entry, art, actions }: { entry: LibraryEntry; art: string | undefined; actions: Actions }): JSX.Element {
  useCover(entry, art, actions);
  return (
    <Card asChild interactive className="w-80! grow flex-row items-center gap-4 overflow-hidden pr-4 text-left">
      <button type="button" onClick={() => actions.play(entry)} aria-label={entry.title}>
        <span className="relative w-17 shrink-0 self-stretch bg-muted">
          {art && <img src={art} alt="" decoding="async" className="absolute inset-0 size-full object-cover" />}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{entry.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{tileMeta(entry)}</span>
        </span>
      </button>
    </Card>
  );
}

/** Wait for `entry`'s cover while it is not there and something on the page shows the title. */
function useCover(entry: LibraryEntry, art: string | undefined, actions: Actions): void {
  useEffect(() => (art ? undefined : actions.wantCover(entry)), [entry, art, actions]);
}

/** What a mounted grid measures: the columns CSS gave it, the height of a row with its gap, that
 *  gap, and the rows on screen. */
interface View extends Rows {
  cols: number;
  pitch: number;
  gap: number;
}

/** `grid`'s view of `count` tiles, kept as the page scrolls and resizes. `null` until the first
 *  tiles are laid out, which is before anything is painted. */
function useView(grid: RefObject<HTMLUListElement | null>, count: number): View | null {
  const [view, setView] = useState<View | null>(null);
  const measure = useEffectEvent(() => {
    const el = grid.current!;
    // The frame's page is what scrolls.
    const page = el.closest("main")!;
    // To 1/64 px, the browser's own unit: a tile on its way in measures with noise below that. An
    // item is as tall as its row, and the empty ones are not measured.
    const rowHeight = Math.round(el.querySelector("li[aria-posinset]")!.getBoundingClientRect().height * 64) / 64;
    if (rowHeight === 0) return;
    const { gridTemplateColumns, rowGap } = getComputedStyle(el);
    const cols = gridTemplateColumns.split(" ").length;
    const gap = parseFloat(rowGap);
    const pitch = rowHeight + gap;
    const top = page.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const rows = rowsInView(top, page.clientHeight, pitch, Math.ceil(count / cols));
    setView((was) => {
      const kept = was?.cols === cols && was.pitch === pitch ? keepRows(was, rows) : rows;
      return kept === was ? was : { cols, pitch, gap, ...kept };
    });
  });
  // After a render: what the page draws above the grid moves it without a scroll or a resize. Not
  // after this hook's own, or two views that each lead to the other would render without end.
  const drawn = useRef(view);
  useLayoutEffect(() => {
    if (view === drawn.current) measure();
    drawn.current = view;
  });
  useLayoutEffect(() => {
    const page = grid.current!.closest("main")!;
    // At once: the rows that scrolled in are in the frame that shows them.
    const onScroll = () => flushSync(measure);
    page.addEventListener("scroll", onScroll, { passive: true });
    const sizes = new ResizeObserver(() => measure());
    sizes.observe(page);
    sizes.observe(grid.current!);
    return () => {
      page.removeEventListener("scroll", onScroll);
      sizes.disconnect();
    };
  }, [grid]);
  return view;
}

/** The place on the shelf of the tile that holds `el`. */
const placeOf = (el: Element): number => Number(el.closest("li")?.getAttribute("aria-posinset")) - 1;

/**
 * The posters. A phone takes three across, 100 px columns with a 12 px gap; a wider page keeps
 * its 8.5 rem columns. Only the rows near the screen are mounted (`grid-window.ts`). An empty item
 * as tall as the rows it stands for fills each gap between them, so the page scrolls as if every
 * row were there.
 *
 * A list rather than an ARIA grid: a grid owes its cells rows, and a wrapping CSS grid has no row
 * to name. Each item says its place and the shelf's size, since the items around it may not be
 * mounted. The arrow keys walk the tiles by the columns the layout resolved to.
 */
function Grid({ entries, screen, actions }: { entries: LibraryEntry[]; screen: LibraryScreen; actions: Actions }): JSX.Element {
  const grid = useRef<HTMLUListElement>(null);
  const light = useForm().paint === "light";
  const view = useView(grid, entries.length);
  /** The title whose tile last had the focus. It stays mounted after the focus leaves the grid, so
   *  the focus can come back to it. */
  const [held, setHeld] = useState<string>();
  /** The first tiles enter one after another. One that scrolls in later is just there. */
  const entering = useRef(true);
  useEffect(() => void (entering.current = false), []);

  const onFocus = (e: FocusEvent<HTMLUListElement>) => {
    setHeld(entries[placeOf(e.target)]?.id);
    // Not for a press: the page must not move between a pointer's down and its up.
    if (light && e.target.matches(":focus-visible")) e.target.closest("li")?.scrollIntoView({ block: "nearest" });
  };
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const tile = e.target as HTMLElement;
    // Up and Down go from cover to cover, one press a row. Left, Right and what leaves the grid
    // are the focus engine's (`focus/engine.ts`), which reaches a Hide button from the top row.
    if (!view || !tile.matches("[data-tile]") || e.key === "ArrowLeft" || e.key === "ArrowRight") return;
    const next = tileFor(e.key, placeOf(tile), view.cols, entries.length);
    if (next === undefined) return;
    e.preventDefault();
    // Home and End reach a row that is not mounted: holding the tile mounts it.
    flushSync(() => setHeld(entries[next]!.id));
    grid.current?.querySelector<HTMLElement>(`li[aria-posinset="${next + 1}"] > [data-tile]`)?.focus();
  };

  const cols = view?.cols ?? 1;
  const rows = Math.ceil(entries.length / cols);
  const heldAt = held === undefined ? -1 : entries.findIndex((e) => e.id === held);
  const tile = (at: number) => {
    const entry = entries[at]!;
    return (
      <Tile
        key={entry.id}
        entry={entry}
        art={screen.art.get(entry.id)}
        running={screen.running === entry.title}
        hide={screen.hide?.name}
        actions={actions}
        place={at + 1}
        count={entries.length}
        entering={entering}
      />
    );
  };
  const items: JSX.Element[] = [];
  if (view) {
    let drawn = 0;
    const skipTo = (row: number) => {
      if (row > drawn) items.push(<li key={`rows from ${drawn}`} aria-hidden="true" className="col-span-full" style={{ height: (row - drawn) * view.pitch - view.gap }} />);
    };
    for (const row of rowsToMount(view, Math.floor(heldAt / cols), rows)) {
      skipTo(row);
      for (let at = row * cols; at < Math.min((row + 1) * cols, entries.length); at++) items.push(tile(at));
      drawn = row + 1;
    }
    skipTo(rows);
  } else {
    for (let at = 0; at < Math.min(FIRST_TILES[light ? "light" : "full"], entries.length); at++) items.push(tile(at));
  }
  return (
    <motion.ul
      ref={grid}
      role="list"
      aria-label={m.lib_title()}
      {...staggerProps(TILE_GAP)}
      className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(6.25rem,1fr))] gap-3 p-0 sm:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] sm:gap-x-5 sm:gap-y-6"
      onFocus={onFocus}
      onKeyDown={onKey}
    >
      {items}
    </motion.ul>
  );
}

/** A poster: 2:3 art carrying the title's state only, then two lines that are always filled: the
 *  title, cut to one line and whole in its tooltip, and where it is from (`tileMeta`). Until its
 *  cover arrives the title stands in the frame; the cover then fades in over it rather than
 *  popping. `hide` names the profile the shelf plays as when this device may hide titles for it:
 *  the tile then offers that, in its corner.
 *
 *  Memoised: a shelf draws again for every cover that arrives, and a tile only for its own. So no
 *  prop here may be made anew on each draw. */
const Tile = memo(function Tile({
  entry,
  art,
  running,
  hide,
  actions,
  place,
  count,
  entering,
}: {
  entry: LibraryEntry;
  art: string | undefined;
  running: boolean;
  hide: string | undefined;
  actions: Actions;
  /** Its place on the shelf, from 1, and how many titles the shelf holds. */
  place: number;
  count: number;
  /** Whether a tile that mounts now takes part in the shelf's entrance. */
  entering: RefObject<boolean>;
}): JSX.Element {
  const [loaded, setLoaded] = useState(false);
  const [enters] = useState(() => entering.current);
  useCover(entry, art, actions);
  return (
    <motion.li
      variants={TILE}
      {...(enters ? {} : SETTLED)}
      aria-posinset={place}
      aria-setsize={count}
      // The margin leaves the row's gap, and with it the focus ring, inside the page's edge.
      className="group/tile relative min-w-0 scroll-my-6"
    >
      {hide && (
        <Button
          size="icon"
          variant="secondary"
          aria-label={`${m.lib_hide_for({ name: hide })}: ${entry.title}`}
          title={m.lib_hide_for({ name: hide })}
          // Shown with the pointer on the tile, with focus, and always where nothing hovers.
          className="absolute top-2 left-2 z-1 size-8 opacity-0 shadow-sm transition-opacity group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={(e) => {
            // The tile leaves on a yes: its neighbour takes the focus, never the top. A tile that
            // has already left took the focus with it, to the body.
            const li = e.currentTarget.closest("li");
            const next = (li?.nextElementSibling ?? li?.previousElementSibling)?.querySelector<HTMLElement>("button[data-tile]");
            const focused = li?.contains(document.activeElement);
            void actions.setHidden(entry, true).then((r) => {
              const now = document.activeElement;
              if (r.done && focused && (now === document.body || li?.contains(now))) next?.focus();
            });
          }}
        >
          <EyeOff className="size-4" />
        </Button>
      )}
      <button
        type="button"
        data-tile
        aria-label={entry.title}
        onClick={() => actions.play(entry)}
        className="group flex w-full flex-col gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="relative block aspect-2/3 w-full overflow-hidden rounded-lg bg-muted ring-1 ring-border transition-shadow group-hover:ring-accent group-hover:shadow-[0_8px_28px_var(--pf-glow)]">
          <span className="absolute inset-0 grid place-items-center p-3 text-center text-sm font-medium text-muted-foreground" aria-hidden="true">
            {entry.title}
          </span>
          {art && (
            <img
              src={art}
              alt=""
              decoding="async"
              // A cover already in the cache can finish before React sees `load`.
              ref={(img) => { if (img?.complete) setLoaded(true); }}
              onLoad={() => setLoaded(true)}
              className={cn(
                "relative size-full object-cover transition-[opacity,transform] duration-300 group-hover:scale-[1.03]",
                loaded ? "opacity-100" : "opacity-0",
              )}
            />
          )}
          {running && <Badge variant="success" className="absolute top-2 right-2 shadow-sm">{m.lib_badge_running()}</Badge>}
        </span>
        <span className="flex flex-col gap-0.5 text-xs">
          <span className="truncate font-medium" title={entry.title}>
            {entry.title}
          </span>
          <span className="truncate text-muted-foreground">{tileMeta(entry)}</span>
        </span>
      </button>
    </motion.li>
  );
});

/** What the shelf's profile hides, read when opened: each title dimmed, with the way back. */
function HiddenSheet({ hidden, actions }: { hidden: NonNullable<LibraryScreen["hidden"]>; actions: Actions }): JSX.Element {
  const none = hidden.entries?.length === 0;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) actions.openHidden(false); }}>
      <DialogContent className="max-w-md" {...(none ? {} : { "aria-describedby": undefined })}>
        <DialogHeader>
          <DialogTitle>{m.lib_hidden_for({ name: hidden.name })}</DialogTitle>
          {none && <DialogDescription>{m.lib_hidden_none({ name: hidden.name })}</DialogDescription>}
        </DialogHeader>
        {hidden.failed ? (
          <div className="grid gap-3">
            <ErrorLine text={m.lib_load_failed()} />
            <Button variant="secondary" onClick={() => actions.openHidden(true)}>{m.common_retry()}</Button>
          </div>
        ) : !hidden.entries ? (
          <Spinner className="mx-auto my-4 size-8" />
        ) : (
          <ul className="m-0 grid list-none gap-1 p-0">
            {hidden.entries.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-3 py-1">
                <span className="min-w-0 truncate text-muted-foreground" title={entry.title}>{entry.title}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`${m.lib_show_for({ name: hidden.name })}: ${entry.title}`}
                  onClick={(e) => {
                    // The row leaves on a yes: the next one's button takes the focus.
                    const li = e.currentTarget.closest("li");
                    const next = (li?.nextElementSibling ?? li?.previousElementSibling)?.querySelector("button");
                    void actions.setHidden(entry, false).then((r) => { if (r.done) next?.focus(); });
                  }}
                >
                  {m.lib_show_for({ name: hidden.name })}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** End the running title this device launched. It asks twice, as the dial does: unsaved progress
 *  in the game is lost. */
function EndGame({ onEnd }: { onEnd: () => void }): JSX.Element {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "secondary"}
      title={m.lib_end_game_confirm_body()}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onEnd();
      }}
      onBlur={() => setArmed(false)}
    >
      <CircleX className="size-4" />
      {armed ? m.lib_end_game_armed() : m.lib_end_game()}
    </Button>
  );
}

/** The host's power actions as this device may run them, and sending this page's log. A
 *  destructive one asks twice, as the native clients' dial does. */
function HostSheet({ host, tools, actions }: { host: string; tools: NonNullable<LibraryScreen["tools"]>; actions: Actions }): JSX.Element {
  const [armed, setArmed] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) actions.openTools(false); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{host}</DialogTitle>
          <DialogDescription>{m.browser_host_actions_body()}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          {tools.busy && tools.actions.length === 0 && <Spinner className="mx-auto my-4 size-8" />}
          {tools.actions.map((a) => (
            <Button
              key={a.id}
              variant={armed === a.id ? "destructive" : "secondary"}
              disabled={!a.enabled || tools.busy}
              title={a.reason}
              onClick={() => {
                if (a.danger && armed !== a.id) return setArmed(a.id);
                setArmed(null);
                actions.hostAction(a.id);
              }}
            >
              {armed === a.id ? m.ring_host_action_confirm({ action: a.title }) : a.title}
            </Button>
          ))}
          <Button variant="ghost" disabled={tools.busy} onClick={() => actions.sendLog()}>
            {m.hostcard_send_logs()}
          </Button>
        </div>
        {tools.note && <p className="text-sm text-muted-foreground">{tools.note}</p>}
      </DialogContent>
    </Dialog>
  );
}
