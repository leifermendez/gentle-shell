// Gentle Shell Desktop design tokens: the values of design/herdr-desktop/01-inspector.html
// (`:root` lines 13-35 and the component CSS), for every Gentle Shell Desktop mod.
//
// SHARED MODULE. This file is the one source for the centre column (gentle-chat, T5) and the
// sidebar / inspector / status mods (T6). A mod can only import files inside its own folder,
// so T6 mods carry a byte-for-byte COPY of this file; edit it here first, then re-copy it
// (`cp herdr/mods/gentle-chat/tokens.js herdr/mods/<mod>/tokens.js`). Pure: no host calls at
// module level (mods reload in place), only `herdr` reads inside the functions.
//
// Colour policy (T5 brief): a token with a Herdr theme role reads `theme()[role]`, so the
// window follows the layout's theme and the theme picker; a token without a role is the exact
// artboard hex. The layout (herdr/layouts/gentle-shell.json) makes the roles equal the artboard
// through its root `"theme": { "light": "gentle-shell-light", "dark": "gentle-shell-dark" }`
// (S14): herdr/themes/gentle-shell-dark.json carries LAYOUT_COLORS in its `colors`, the light
// file LIGHT_COLORS; without them, the roles show the person's theme (graphite, ...) and only the
// hex tokens stay Gentle. The hex of the appearance Herdr shows (`settings().dark`) is used.

import { fonts, settings } from "herdr";

// name: [BuilderBot Cloud dark hex, Herdr theme role or null, source]
const TOKENS = {
  canvas: ["#0d1117", "canvas", "window canvas"],
  background: ["#161b22", "background", "centre card"],
  chrome: ["#161b22", "chrome", "sidebar, tabs, status bar"],
  surface: ["#1c2128", "surface", "inset fills"],
  raised: ["#21262d", "raised", "menus, chips"],
  user: ["#21262d", null, "user bubble"],
  selected: ["#21262d", "selected", "selected row"],
  hover: ["#1c2128", "hover", "hover fill"],
  line: ["#30363d", "border", "hairline"],
  lineStrong: ["#484f58", "input", "input and button border"],
  text: ["#c9d1d9", "foreground", "ink"],
  muted: ["#b1bac4", "muted", "secondary text"],
  faint: ["#8b949e", "dim", "tertiary text"],
  accent: ["#f778ba", "accent", "magenta text"],
  accentSoft: ["#f778ba", null, "magenta hover text"],
  cta: ["#db2777", "solid", "primary fill"],
  onCta: ["#ffffff", "solid_foreground", "text on the primary fill"],
  ok: ["#3fb950", "done", "githubDark-success"],
  warn: ["#d29922", "blocked", "githubDark-warning"],
  err: ["#ff7b72", null, "githubDark-danger"],
  info: ["#58a6ff", "working", "githubDark-accent"],
  onAccent: ["#0d1117", null, "text on the accent"],
  btnLine: ["#30363d", null, ".btn border"],
};

export const LAYOUT_COLORS = {
  ...Object.fromEntries(Object.values(TOKENS).filter(([, role]) => role).map(([hex, role]) => [role, hex])),
  popover: "#161b22",
  accent_foreground: "#0d1117",
};

// BuilderBot Cloud light palette; mirrors herdr/themes/gentle-shell-light.json `colors`.
const LIGHT = {
  canvas: "#fbfbfc",
  background: "#ffffff",
  chrome: "#ffffff",
  surface: "#f7f8f9",
  raised: "#f3f4f6",
  user: "#f3f4f6",
  selected: "#f3f4f6",
  hover: "#f7f8f9",
  line: "#e8eaed",
  lineStrong: "#d5d8dc",
  text: "#111827",
  muted: "#5d6167",
  faint: "#636874",
  accent: "#be185d",
  accentSoft: "#831843",
  cta: "#db2777",
  onCta: "#ffffff",
  ok: "#15803d",
  warn: "#b45309",
  err: "#dc2626",
  info: "#2563eb",
  onAccent: "#ffffff",
  btnLine: "#e5e7eb",
};

// What herdr/themes/gentle-shell-light.json `colors` sets (the light LAYOUT_COLORS).
export const LIGHT_COLORS = {
  ...Object.fromEntries(Object.entries(TOKENS).filter(([, [, role]]) => role).map(([name, [, role]]) => [role, LIGHT[name]])),
  popover: "#ffffff",
  accent_foreground: "#ffffff",
  idle: "#636874",
  selection: "#db277726",
};

const isColor = (v) => typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v);

// Whether Herdr shows the dark appearance now (settings().dark); dark when it does not say.
export function isDark() {
  try { return settings()?.dark !== false; } catch { return true; }
}

// The palette for one render: `t` is `theme()`.
export function palette(t) {
  const p = {};
  const dark = isDark();
  for (const [name, [hex, role]] of Object.entries(TOKENS)) {
    const own = dark ? hex : LIGHT[name];
    p[name] = role && isColor(t?.[role]) ? t[role] : own;
  }
  return p;
}

// `#rrggbb` + alpha (0..1) → `#rrggbbaa`, as the artboard's 8-digit hexes (`#e0c27a14`).
export function alpha(color, a) {
  const c = String(color);
  const six = /^#[0-9a-fA-F]{6}$/.test(c) ? c : /^#[0-9a-fA-F]{8}$/.test(c) ? c.slice(0, 7) : null;
  if (!six) return c;
  return six + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, "0");
}

// Type: BuilderBot Cloud's stacks; the first installed family wins, like CSS. Native windows only
// see installed families, so the static Cal Sans UI / Geist Mono cuts must be installed.
const SANS = ["Cal Sans UI", "Plus Jakarta Sans", "SF Pro Text", "SF Pro", ".SystemUIFont"];
const MONO = ["Geist Mono", "JetBrains Mono", "SF Mono", "Menlo"];
let installed = null;
function pick(stack) {
  if (!installed) {
    try { installed = new Set(fonts()); } catch { installed = new Set(); }
  }
  return stack.find((f) => installed.has(f)) ?? stack[stack.length - 1];
}
export const sans = () => pick(SANS);
export const mono = () => pick(MONO);

// Radii (l.34) and the window's own numbers.
export const R = { sm: 8, md: 12, lg: 16, pill: 999, inner: 6, kbd: 5, window: 10 };
