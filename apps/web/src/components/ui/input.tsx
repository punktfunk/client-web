// The client's Input IS @unom/ui's form input (border-input / muted-foreground / ring). On a device
// whose keyboard opens by itself over a focused field, it is a focus stop that opens on OK.

import { tvBack } from "@punktfunk/stream";
import { InputText } from "@unom/ui/form/input-text";
import { type ComponentProps, type JSX, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useForm } from "../../ui/form.ts";
import { typingKey } from "../../ui/focus/typing.ts";

type Props = Omit<ComponentProps<typeof InputText>, "ref" | "readOnly">;

export function Input(props: Props): JSX.Element {
  return useForm().keyboard === "onscreen" ? <OpenedInput {...props} /> : <InputText {...props} />;
}

/**
 * Closed, the field is read-only, which no browser opens a keyboard for. OK or a click opens it, and
 * Done, Cancel or Back closes it with the focus still on it (`typing.ts`). Its screen hears `onBlur`
 * when the focus leaves and on Done, so a field that saves when left saves on Done as well.
 */
function OpenedInput({ onKeyDown, onClick, onBlur, ...props }: Props): JSX.Element {
  const [open, setOpen] = useState(false);
  /** The blur under way is this field's own and the focus comes straight back. */
  const quiet = useRef(false);
  /** A set's keyboard follows the focus, not the attribute, so the field is focused anew. */
  const turn = (el: HTMLInputElement, to: "open" | "done" | "cancel") => {
    flushSync(() => setOpen(to === "open"));
    quiet.current = to !== "done";
    el.blur();
    quiet.current = false;
    el.focus({ preventScroll: true });
    if (to === "open") el.setSelectionRange(el.value.length, el.value.length);
  };
  return (
    <InputText
      {...props}
      readOnly={!open}
      data-typing={open ? "open" : "closed"}
      // The set's keyboard hears the controller too, so its presses are not the page's meanwhile.
      data-focus-hold={open ? "" : undefined}
      onClick={(e) => {
        onClick?.(e);
        if (!open) turn(e.currentTarget, "open");
      }}
      onKeyDown={(e) => {
        const did = typingKey(open, e.nativeEvent, tvBack(e.nativeEvent));
        if (did === "pass") return onKeyDown?.(e);
        e.preventDefault();
        turn(e.currentTarget, did);
      }}
      onBlur={(e) => {
        if (quiet.current) return;
        setOpen(false);
        onBlur?.(e);
      }}
    />
  );
}
