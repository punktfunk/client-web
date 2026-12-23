// The page's real stylesheet, so a story is drawn by the same rules as the client.
import "../src/styles.css";
import { definePreview } from "@storybook/react-vite";
import { useEffect } from "react";
import { applyForm, DESK, FormContext, TV } from "../src/ui/form.ts";

export default definePreview({
  addons: [],
  // The form every story draws in: the toolbar's pick, `&globals=form:tv` in a story's address, or
  // a story's own `globals: { form: "tv" }`.
  globalTypes: {
    form: {
      description: "The form the web shell draws in",
      toolbar: { title: "Form", items: ["desk", "tv"], dynamicTitle: true },
    },
  },
  initialGlobals: { form: "desk" },
  parameters: {
    // Every screen is `fixed inset-0`: it owns the viewport, and a padded canvas would only
    // show as a strip around it.
    layout: "fullscreen",
    backgrounds: { disable: true },
  },
  decorators: [
    (Story, { globals }) => {
      const form = globals["form"] === "tv" ? TV : DESK;
      // Not in an effect: the story's own entrance would start first.
      applyForm(form);
      // `index.html` pins `<html class="dark">`; @unom/ui's `dark:` variants key on it.
      // The client has no light theme to switch to, so there is no toolbar for one.
      useEffect(() => {
        document.documentElement.classList.add("dark");
      }, []);
      return (
        <FormContext value={form}>
          <Story />
        </FormContext>
      );
    },
  ],
});
