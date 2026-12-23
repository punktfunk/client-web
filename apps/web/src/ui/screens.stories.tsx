import type { Meta, StoryObj } from "@storybook/react-vite";
import { toast } from "@unom/ui/toast";
import { type JSX, useEffect, useState } from "react";
import { fn } from "storybook/test";
import { CoverReads } from "./cover-reads.ts";
import { cover, noop, SCREENS } from "./fixtures.ts";
import { ShellFrame, Toasts } from "./shell.tsx";
import type { Actions, Screen } from "./types.ts";

/** Every action as a spy, so a click shows up in the Actions panel instead of vanishing. */
const actions = Object.fromEntries(
  Object.keys(noop).map((name) => [name, fn().mockName(name)]),
) as unknown as Actions;

const meta = {
  title: "Screens",
  component: ShellFrame,
  args: { actions },
} satisfies Meta<typeof ShellFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

const of = (screen: Screen): Story => ({ args: { screen } });

export const Home = of(SCREENS["home"]);
export const HomeAdd = of(SCREENS["home-add"]);
export const HomeFirstRun = of(SCREENS["home-first-run"]);
export const HomeError = of(SCREENS["home-error"]);
export const Connecting = of(SCREENS["connecting"]);
export const Waking = of(SCREENS["waking"]);
export const Starting = of(SCREENS["starting"]);
export const Accept = of(SCREENS["accept"]);
export const Pair = of(SCREENS["pair"]);
export const PairAgain = of(SCREENS["pair-again"]);
export const PairRefused = of(SCREENS["pair-refused"]);
export const Waiting = of(SCREENS.waiting);
export const Profiles = of(SCREENS["profiles"]);
export const ProfilesGone = of(SCREENS["profiles-gone"]);
export const SeatWait = of(SCREENS["seat"]);
export const Unlock = of(SCREENS["unlock"]);
export const UnlockRefused = of(SCREENS["unlock-refused"]);
export const UnlockWait = of(SCREENS["unlock-wait"]);
export const UnlockPassword = of(SCREENS["unlock-password"]);
export const Opening = of(SCREENS["opening"]);
export const Link = of(SCREENS.link);
export const Trust = of(SCREENS["trust"]);
export const Library = of(SCREENS["library"]);
/** A profile's shelf. The hide button shows with the pointer on a tile or with focus, so the
 *  story puts focus on the first one. */
export const LibraryProfile: Story = {
  args: { screen: SCREENS["library-profile"] },
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>("li > button[title]")?.focus();
  },
};
export const LibraryHideDone: Story = {
  args: { screen: SCREENS["library-profile"] },
  render: ({ screen, actions }) => (
    <Said screen={screen} actions={actions} say={() => toast("Hades is hidden for Kid", { duration: Infinity, action: { label: "Undo", onClick: () => {} } })} />
  ),
};
export const LibraryHideRefused: Story = {
  args: { screen: SCREENS["library-profile"] },
  render: ({ screen, actions }) => (
    <Said
      screen={screen}
      actions={actions}
      say={() => toast.error("This device can't change this profile. Ask the host's owner to change it in the web console.", { duration: Infinity })}
    />
  ),
};
export const LibraryHidden = of(SCREENS["library-hidden"]);
export const LibraryHiddenNone = of(SCREENS["library-hidden-none"]);
export const LibraryHiddenFailed = of(SCREENS["library-hidden-failed"]);
/** 362 games on a host that takes a moment for each cover, and that hides a game when asked. Each
 *  cover read leaves a `cover-read` mark in the page's performance timeline. */
export const LibraryLarge: Story = {
  args: { screen: SCREENS["library-large"] },
  render: ({ actions }) => <LargeLibrary actions={actions} />,
};
export const LibraryEmpty = of(SCREENS["library-empty"]);
export const LibraryLoading = of(SCREENS["library-loading"]);
export const LibraryOffline = of(SCREENS["library-offline"]);
export const LibraryNone = of(SCREENS["library-none"]);
export const Streaming = of(SCREENS["streaming"]);
export const StreamingHint = of(SCREENS["streaming-hint"]);
export const StreamingDiagnostics = of(SCREENS["streaming-diagnostics"]);
export const StreamingCaptured = of(SCREENS["streaming-captured"]);
export const StreamingMenu = of(SCREENS["streaming-menu"]);
export const SettingsStreaming = of(SCREENS["settings-streaming"]);
export const ErrorCard = of(SCREENS["error"]);

/** The one screen with controls that must visibly respond, so it keeps a copy of its values. */
export const Settings: Story = {
  args: { screen: SCREENS["settings"] },
  render: ({ actions }) => <LiveSettings actions={actions} />,
};

/** A screen with the line the page said about it: the shell's toaster, as the page mounts it. */
function Said({ screen, actions, say }: { screen: Screen; actions: Actions; say: () => void }): JSX.Element {
  // Once, on mount: the line is the story.
  useEffect(() => {
    say();
    return () => void toast.dismiss();
  }, []);
  return (
    <>
      <ShellFrame screen={screen} actions={actions} />
      <Toasts />
    </>
  );
}

function LargeLibrary({ actions }: { actions: Actions }): JSX.Element {
  const [screen, setScreen] = useState(SCREENS["library-large"]);
  const [own] = useState((): Actions => {
    const { art } = SCREENS["library-large"];
    const asked = new Set<string>();
    const covers = new CoverReads(({ id }) => {
      if (asked.has(id)) return null;
      asked.add(id);
      performance.mark("cover-read", { detail: id });
      return new Promise((r) => setTimeout(r, 120)).then(() => {
        art.set(id, cover(asked.size * 31));
        setScreen((s) => ({ ...s }));
      });
    });
    return {
      ...actions,
      wantCover: (entry) => covers.want(entry),
      setHidden: async (entry) => {
        await new Promise((r) => setTimeout(r, 50));
        setScreen((s) => ({ ...s, entries: s.entries.filter((e) => e !== entry) }));
        return { done: true, notice: "" };
      },
    };
  });
  return <ShellFrame screen={screen} actions={own} />;
}

function LiveSettings({ actions }: { actions: Actions }): JSX.Element {
  const [screen, setScreen] = useState(SCREENS["settings"]);
  return (
    <ShellFrame
      screen={screen}
      actions={{
        ...actions,
        setSettings: (patch) => {
          actions.setSettings(patch);
          setScreen((s) => ({ ...s, values: { ...s.values, ...patch } }));
        },
      }}
    />
  );
}
