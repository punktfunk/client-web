// Which marks a controller's buttons carry, by its kind (`padKind`), as `GlyphStyle::from_pref` in
// the console has it.

export type PadFamily = "letters" | "shapes" | "nintendo";

const FAMILY: Readonly<Record<string, PadFamily>> = {
  dualsense: "shapes",
  dualsenseedge: "shapes",
  dualshock4: "shapes",
  switchpro: "nintendo",
  "8bitdopro2": "nintendo",
  "8bitdopro3": "nintendo",
  joyconpair: "nintendo",
  switch2pro: "nintendo",
  switch2gamecube: "nintendo",
};

export const padFamily = (kind: string): PadFamily => FAMILY[kind] ?? "letters";
