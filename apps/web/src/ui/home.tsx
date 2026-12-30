// The Hosts tab. A card is a host, and clicking it streams that host's desktop, as on every other
// punktfunk client; its library, its name and its link are in the card's menu. A new host is
// added from a sheet, or from the page itself while there is none.

import { clipboardUsable, packaged, type ScreenPick, type ScreenTargets, screenCard, screenNote, screenRows } from "@punktfunk/stream";
import { cn } from "@unom/ui/lib/utils";
import { Gamepad2, LibraryBig, Link2, Monitor, MoreHorizontal, Pencil, Play, Plus, Power, Trash2, UserRound } from "lucide-react";
import { motion } from "motion/react";
import { Fragment, type JSX, useState } from "react";
import { GROUP, ROW_GAP, staggerProps } from "@/components/stagger";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Menu, MenuCheckboxItem, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { m } from "../paraglide/messages.js";
import { Body, PageHead } from "./frame.tsx";
import { bare, ErrorLine, labelOf, status, tileOf } from "./pieces.tsx";
import type { Actions, HostCard, Screen } from "./types.ts";

type HomeScreen = Extract<Screen, { kind: "home" }>;

/**
 * The console's grid: a column count per width of the LIST, never a track that fits itself to
 * what is in it. `grid-cols-N` is `repeat(N, minmax(0, 1fr))`, so every card is exactly one
 * share of the row and the gaps between them are the gap and nothing else — an address that
 * does not wrap, or a card that would rather size itself, cannot push its column wider than the
 * next one. Container queries, so the count follows the page and not the window with the
 * sidebar still in it.
 */
const GRID = "m-0 grid list-none grid-cols-1 gap-card p-0 @lg:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-5";

export function Home({ screen, actions }: { screen: HomeScreen; actions: Actions }): JSX.Element {
  const first = screen.hosts.length === 0;
  return (
    <Body>
      <PageHead title={m.hosts_tab()} sub={first ? m.browser_hosts_sub_first() : m.browser_hosts_sub()}>
        {!first && (
          <Button size="sm" variant="secondary" onClick={() => actions.setAdding(true)}>
            <Plus className="size-4" />
            {m.hosts_add()}
          </Button>
        )}
      </PageHead>
      {first ? (
        <Card className="w-full max-w-lg p-8">
          <AddHostForm screen={screen} actions={actions} />
        </Card>
      ) : (
        <div className="@container">
          {/* Its own cadence, tighter than the page's: a card a beat would make a wall of hosts
              take seconds to arrive. */}
          <motion.ul {...staggerProps(ROW_GAP)} className={GRID}>
            {screen.hosts.map((host) => (
              <HostTile key={host.origin} host={host} actions={actions} />
            ))}
          </motion.ul>
        </div>
      )}
      {!first && (
        <Dialog open={screen.adding} onOpenChange={(open) => actions.setAdding(open)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{m.hosts_add_title()}</DialogTitle>
              <DialogDescription>{m.hosts_add_hint()}</DialogDescription>
            </DialogHeader>
            <AddHostForm screen={screen} actions={actions} />
          </DialogContent>
        </Dialog>
      )}
    </Body>
  );
}

function AddHostForm({ screen, actions }: { screen: HomeScreen; actions: Actions }): JSX.Element {
  const [address, setAddress] = useState("");
  const submit = () => actions.connect(address);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Input
        autoFocus
        type="text"
        placeholder="192.168.1.25"
        autoComplete="off"
        spellCheck={false}
        aria-label={m.hosts_field_address()}
        disabled={!!screen.busy}
        value={address}
        onChange={(e) => setAddress(e.currentTarget.value)}
      />
      {screen.error && <ErrorLine text={screen.error} />}
      <Button type="submit" disabled={!!screen.busy || !address.trim()}>
        {screen.busy ? m.dial_connecting() : m.common_connect()}
      </Button>
    </form>
  );
}

/** The tile's corners, and the card's: the tile's plus the card's 16 px padding (`p-4`), so the
 *  two curves run parallel. */
const TILE_RADIUS = 10;
const CARD_RADIUS = TILE_RADIUS + 16;

/** The tile's fill and ink for what `tileOf` says. */
const TILE = {
  lit: "bg-linear-to-br from-brand to-brand-light/80 text-white shadow-[0_4px_16px_var(--pf-glow)]",
  asleep: "bg-foreground/10 text-muted-foreground",
  outline: "bg-primary/10 text-primary ring-1 ring-primary/30",
} as const;

/**
 * One host in two lines: its name, then its status with the screen it streams after a dot. The
 * tile says whether the host answers, and the text never stands taller than the tile, so the
 * tile's inset is the same on three sides. The item is a pass-through group, so the card and its
 * menu button arrive together in the cascade; `grid` with `w-full` makes the card the cell's
 * width. The menu button is a pointer's size under a mouse and a finger's on touch.
 */
function HostTile({ host, actions }: { host: HostCard; actions: Actions }): JSX.Element {
  const [editing, setEditing] = useState(false);
  const state = status(host);
  const label = labelOf(host);
  const paired = !!host.fingerprint;
  const left = host.resume;
  const tile = tileOf(host);
  const screen = host.screens && screenCard(host.screens);
  const line = screen ? `${state.text} · ${screen}` : state.text;
  // A click wakes an asleep host the page's server can wake; once it answers, the next click streams.
  const asleep = !!host.wake && host.reach === "unreachable";
  if (editing) {
    const commit = (value: string) => {
      actions.rename(host.origin, value);
      setEditing(false);
    };
    return (
      <motion.li variants={GROUP} className="grid min-w-0">
        <Card className="w-full min-w-0 gap-2 p-padding-card">
          <Input
            autoFocus
            defaultValue={label}
            aria-label={m.browser_hostcard_rename_a11y({ address: bare(host.origin) })}
            onKeyDown={(e) => {
              // An IME's Enter and Escape pick or drop a candidate; they are not the player's.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") commit(e.currentTarget.value);
              if (e.key === "Escape") setEditing(false);
            }}
            onBlur={(e) => commit(e.currentTarget.value)}
          />
          <span className="text-xs text-muted-foreground">{m.browser_hostcard_rename_hint({ save_key: "Enter", cancel_key: "Escape" })}</span>
        </Card>
      </motion.li>
    );
  }
  return (
    <motion.li variants={GROUP} className="relative grid min-w-0">
      <Card
        asChild
        interactive
        className="w-full min-w-0 items-stretch p-4 text-left hover:ring-accent/70"
        style={{ borderRadius: CARD_RADIUS }}
      >
        <button
          type="button"
          disabled={host.waking}
          onClick={() => (asleep ? actions.wake(host.origin) : actions.streamDesktop(host.origin))}
          aria-label={`${asleep ? m.browser_hostcard_wake_a11y({ host: label }) : m.browser_hostcard_stream_a11y({ host: label })}, ${line}`}
          title={host.plane ?? bare(host.origin)}
        >
          <span className="flex min-w-0 items-center gap-3 pr-9 pointer-coarse:pr-11">
            <span className={cn("grid size-11 shrink-0 place-items-center", TILE[tile])} style={{ borderRadius: TILE_RADIUS }}>
              <Monitor className="size-5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate font-semibold", tile === "asleep" && "text-muted-foreground")}>{label}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{line}</span>
            </span>
          </span>
        </button>
      </Card>
      <Menu>
        <MenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            className="absolute top-1/2 right-3 size-8 -translate-y-1/2 pointer-coarse:right-2 pointer-coarse:size-11"
            aria-label={m.browser_hostcard_more_a11y({ host: label })}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </MenuTrigger>
        <MenuContent className="max-w-80">
          {left && host.reach === "ok" && (
            <MenuItem onSelect={() => actions.resume(host.origin, left)}>
              <Gamepad2 />
              {m.lib_resume_title({ title: left.title })}
            </MenuItem>
          )}
          <MenuItem onSelect={() => actions.streamDesktop(host.origin)}>
            <Play />
            {m.browser_hostcard_stream_desktop()}
          </MenuItem>
          {paired && (
            <MenuItem onSelect={() => actions.browse(host.origin)}>
              <LibraryBig />
              {m.hostcard_browse_library()}
            </MenuItem>
          )}
          {paired && (
            <MenuItem onSelect={() => actions.switchProfile(host.origin)}>
              <UserRound />
              {m.hostcard_switch_profile()}
            </MenuItem>
          )}
          {host.wake && (
            <MenuItem disabled={host.waking || host.reach === "ok"} onSelect={() => actions.wake(host.origin)}>
              <Power />
              {m.hostcard_wake()}
            </MenuItem>
          )}
          {host.screens && <ScreenSection targets={host.screens} onPick={(pick) => actions.setScreen(host.origin, pick)} />}
          <MenuSeparator />
          {paired && clipboardUsable() && !packaged() && (
            <MenuCheckboxItem
              checked={!!host.clipboard}
              onCheckedChange={(on) => actions.setClipboard(host.origin, on)}
              className="items-start"
            >
              <span className="min-w-0 flex-1">
                {m.hostcard_share_clipboard()}
                <span className="block text-xs text-muted-foreground">{m.hosts_clipboard_hint()}</span>
              </span>
            </MenuCheckboxItem>
          )}
          <MenuItem onSelect={() => setEditing(true)}>
            <Pencil />
            {m.common_rename()}
          </MenuItem>
          <MenuItem onSelect={() => actions.copyLink(host.origin)}>
            <Link2 />
            {m.hostcard_copy_link()}
          </MenuItem>
          <MenuItem className="text-destructive [&_svg]:text-destructive" onSelect={() => actions.forget(host.origin)}>
            <Trash2 />
            {m.hostcard_remove()}
          </MenuItem>
        </MenuContent>
      </Menu>
    </motion.li>
  );
}

/**
 * The card's Screen section, from the same rows every client draws: the roles with their hints,
 * the monitors under their heading, one checked row, and why nothing can be picked when the host
 * decides. Picking the checked row writes nothing.
 */
function ScreenSection({ targets, onPick }: { targets: ScreenTargets; onPick: (pick: ScreenPick) => void }): JSX.Element {
  const rows = screenRows(targets);
  const note = screenNote(targets);
  return (
    <>
      <MenuSeparator />
      <MenuLabel>{m.hostcard_section_screen()}</MenuLabel>
      <MenuRadioGroup
        value={rows.find((r) => r.checked)?.id ?? ""}
        onValueChange={(id) => {
          const pick = rows.find((r) => r.id === id)?.pick;
          if (pick) onPick(pick);
        }}
      >
        {rows.map((r) => (
          <Fragment key={r.id}>
            {r.header && <MenuLabel>{r.header}</MenuLabel>}
            <MenuRadioItem value={r.id} disabled={!r.pickable} className="items-start">
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-3">
                  {r.label}
                  {r.detail && <span className="text-xs text-muted-foreground">{r.detail}</span>}
                </span>
                {(r.reason ?? r.hint) && <span className="block text-xs text-muted-foreground">{r.reason ?? r.hint}</span>}
              </span>
            </MenuRadioItem>
          </Fragment>
        ))}
      </MenuRadioGroup>
      {note && <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{note}</p>}
    </>
  );
}
