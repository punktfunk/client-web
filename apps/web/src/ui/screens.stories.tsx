import type { Meta, StoryObj } from "@storybook/react-vite";
import { toast, Toaster } from "@unom/ui/toast";
import { type JSX, useEffect, useState } from "react";
import { fn } from "storybook/test";
import { noop, SCREENS } from "./fixtures.ts";
import { ShellFrame } from "./shell.tsx";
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
export const Starting = of(SCREENS["starting"]);
export const Accept = of(SCREENS["accept"]);
export const Pair = of(SCREENS["pair"]);
export const PairAgain = of(SCREENS["pair-again"]);
export const PairRefused = of(SCREENS["pair-refused"]);
export const Waiting = of(SCREENS.waiting);
export const Profiles = of(SCREENS["profiles"]);
export const ProfilesGone = of(SCREENS["profiles-gone"]);
export const TakeOver = of(SCREENS["takeover"]);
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
export const LibraryEmpty = of(SCREENS["library-empty"]);
export const LibraryLoading = of(SCREENS["library-loading"]);
export const LibraryOffline = of(SCREENS["library-offline"]);
export const LibraryNone = of(SCREENS["library-none"]);
export const Streaming = of(SCREENS["streaming"]);
export const StreamingHint = of(SCREENS["streaming-hint"]);
export const StreamingDiagnostics = of(SCREENS["streaming-diagnostics"]);
export const StatsCompact = of(SCREENS["stats-compact"]);
export const StatsCompactLow = of(SCREENS["stats-compact-low"]);
export const StatsNormalStandard = of(SCREENS["stats-normal-standard"]);
export const StatsNormalAdvanced = of(SCREENS["stats-normal-advanced"]);
export const StatsDetailedStandard = of(SCREENS["stats-detailed-standard"]);
export const StatsDetailedAdvanced = of(SCREENS["stats-detailed-advanced"]);
export const StreamingCaptured = of(SCREENS["streaming-captured"]);
export const StreamingMenu = of(SCREENS["streaming-menu"]);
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
      <Toaster offset={{ right: "max(24px, env(safe-area-inset-right))" }} />
    </>
  );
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
