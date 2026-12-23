// A stream's page with the library's real input behind it and a recorder where the host would be:
// what a controller does to the page and what the host hears are one sequence, and only a browser
// with both shows it. `tools/focus-walk.mjs` steers it; it is no picture of a screen.

import { pageHasPads, pageShortcuts } from "@punktfunk/stream";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type JSX, useEffect, useRef, useState } from "react";
import { fn } from "storybook/test";
import { InputPipe } from "../../../../../packages/stream/src/input.ts";
import { noop, SCREENS } from "../fixtures.ts";
import { ShellFrame } from "../shell.tsx";
import type { Actions } from "../types.ts";

const actions = Object.fromEntries(Object.keys(noop).map((name) => [name, fn().mockName(name)])) as unknown as Actions;

/** Called with the buttons and the left stick of each pad state, and with `key` for each key, that
 *  would reach a host. */
const host = fn().mockName("host");

const meta = { title: "Walk/Stream", component: LiveStream, args: { actions, host } } satisfies Meta<typeof LiveStream>;
export default meta;

export const Controller: StoryObj<typeof meta> = {};

function LiveStream({ actions, host }: { actions: Actions; host: (...said: unknown[]) => void }): JSX.Element {
  const [menu, setMenu] = useState(false);
  const [settings, setSettings] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let last = "";
    const module = {
      _pf_gamepad: (_pad: number, buttons: number, x: number, y: number) => {
        const state = [buttons, x || 0, y || 0];
        if (last !== (last = state.join())) host(...state);
      },
      _pf_input: (kind: number, code: number) => {
        if (kind < 2) host("key", code);
      },
      _pf_gamepad_arrival() {},
      _pf_gamepad_remove() {},
      _pf_pad_kind: () => 0,
      stringToNewUTF8: () => 0,
      _free() {},
    };
    const pipe = new InputPipe(module as never, canvas.current!, {
      streamWidth: 1920,
      streamHeight: 1080,
      pointer: "absolute",
      deadzone: 0.05,
      shortcuts: pageShortcuts(""),
      onShortcut: (action) => action === "ring" && setMenu((on) => !on),
    });
    pipe.attach();
    let frame = requestAnimationFrame(function poll() {
      pipe.poll(pageHasPads());
      frame = requestAnimationFrame(poll);
    });
    return () => {
      cancelAnimationFrame(frame);
      pipe.detach();
    };
  }, [host]);
  return (
    <>
      <canvas ref={canvas} className="fixed inset-0 size-full" />
      <ShellFrame
        screen={settings ? SCREENS["settings-streaming"] : { ...SCREENS["streaming"], menu }}
        actions={{
          ...actions,
          openMenu: (on) => {
            actions.openMenu(on);
            setMenu(on);
          },
          openSettings: (on) => {
            actions.openSettings(on);
            setSettings(on);
          },
        }}
      />
    </>
  );
}
