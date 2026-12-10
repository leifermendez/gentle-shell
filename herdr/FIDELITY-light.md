# Gentle Shell Desktop — light theme (S14)

LuisSarmientoM (PR feedback): "Falta tema light". The window now follows the appearance Herdr
shows: the system's light or dark mode, or settings.json `appearance` (`"light"` / `"dark"`).
Both appearances follow the BuilderBot brand kit (`Brandkit · bbc-harness`, `.s.dk` and `.s.lt`).
A light value stays at the brand kit's only while its text clears WCAG AA; the ones that do not
are darkened in the same hue (see Palette).

## How it switches (the choice)

Herdr's layout root `colors` apply in **both** appearances (Herdr's AGENTS.md, "The look"), so the
old root `colors` forced the dark palette everywhere. A layout cannot vary `colors` per appearance,
but its root `theme` can be a pair. So:

- `herdr/layouts/gentle-shell.json` root: `"theme": { "light": "gentle-shell-light", "dark":
  "gentle-shell-dark" }`, and no root `colors`.
- `herdr/themes/gentle-shell-dark.json`: Herdr's `graphite` palette (background, foreground,
  selection, the 16 ANSI colours: what the terminals showed before) plus, in its `colors`, exactly
  the former root `colors`. Herdr resolves a theme file's `colors` the same way as layout `colors`
  (herdr-app 0.1.15 `settings.rs`: `resolve(palette, theme colors + settings colors + layout
  colors)`), so every `theme()` role in dark is the value it was. Live check: a `herdr-app shot`
  before and after the change is pixel-identical (1890×2014) except the new "Add machine" row.
- `herdr/themes/gentle-shell-light.json`: the light palette and its terminal colours.
- The mods read roles through `theme()`; the colours with no Herdr role (user bubble, accent-soft,
  error, text on the accent, the button line) come from `tokens.js` `HEX` (dark) or `HEX_LIGHT`
  (`gentle-tokens/tokens.js`, byte-identical in nine mods) and `LIGHT` (`gentle-chat/tokens.js`),
  picked by `settings().dark`. A theme pick in Herdr's Settings still overrides the layout (Herdr's
  rule) and the mods follow its roles.
- `gentle-shell desktop` installs both theme files into `<herdr home>/themes/` (recorded in
  `state.json` as ours; a file of the same name that was not ours is kept in `originals` and put
  back by `--uninstall`).

Rejected: two layouts (`gentle-shell` / `gentle-shell-light`) do not follow the system and double
the layout to keep in sync; colours computed only in the mods leave Herdr-drawn parts (canvas,
borders, pane frames, terminals, dividers) dark.

## Palette

Contrast is WCAG 2.x against the surfaces text sits on (canvas = the window and the centre card,
chrome = sidebar, tab bar, inspector, status bar, selected = the highlighted row). AA for text is
4.5:1.

| Token | Theme role | Dark | Light | Brand kit light, if different | Light contrast |
|---|---|---|---|---|---|
| canvas | `canvas` | `#0d1117` | `#fbfbfc` | | — |
| chrome | `chrome`, `background`, `popover` | `#161b22` | `#ffffff` | | — |
| surface / hover | `surface`, `hover` | `#1c2128` | `#f7f8f9` | | — |
| raised / selected | `raised`, `selected` | `#21262d` | `#f3f4f6` | | — |
| user bubble | (none) | `#21262d` | `#f3f4f6` | | — |
| line | `border` | `#30363d` | `#e8eaed` | | — |
| line-strong | `input` | `#484f58` | `#d5d8dc` | | — |
| text | `foreground` | `#c9d1d9` | `#111827` | | 17.2 canvas · 17.7 chrome · 16.1 selected |
| muted | `muted` | `#b1bac4` | `#5d6167` | | 6.0 · 6.2 · 5.7 |
| faint | `dim`, `idle` | `#8b949e` | `#636874` | `#6b7280` (4.4 on selected) | 5.4 · 5.6 · 5.1 |
| accent | `accent` | `#f778ba` | `#be185d` | `#db2777` (4.4 canvas, 4.2 selected) | 5.8 · 6.0 · 5.5 |
| accent-soft | (none) | `#f778ba` | `#831843` | | 9.3 · 9.6 · 8.8 |
| call-to-action fill | `solid` | `#db2777` | `#db2777` | | 4.6 for its white text |
| on accent | `accent_foreground` | `#0d1117` | `#ffffff` | | 6.0 on the accent |
| ok | `done` | `#3fb950` | `#15803d` | `#16a34a` (3.0–3.3) | 4.8 · 5.0 · 4.6 |
| warn | `blocked` | `#d29922` | `#b45309` | `#d97706` (2.9–3.2) | 4.9 · 5.0 · 4.6 |
| err | (none) | `#ff7b72` | `#dc2626` | | 4.7 · 4.8 · 4.4 |
| info | `working` | `#58a6ff` | `#2563eb` | | 5.0 · 5.2 · 4.7 |
| button line | (none) | `#30363d` | `#e5e7eb` | | — |
| selection | `selection` | `#db277733` | `#db277726` | | — |

Light text keeps the brand kit's hue; only faint, accent, ok and warn are darker than the brand kit,
because its values fall below 4.5:1. Error text (no theme role) is the brand kit's `#dc2626`, 4.4:1
on selected rows. `tests/gentle-shell-desktop.test.ts` checks the theme files parse as Herdr theme
files, pins the dark palette and the light ink, and checks that every light text role is ≥ 4.5:1 on
canvas, chrome, selected, background and popover.

### Terminal colours (light)

Background `#ffffff`, foreground `#111827`, cursor `#db2777`, selection `#fce7f3`. ANSI: GitHub /
Tailwind light tones, with magenta `#db2777` and bright magenta `#be185d`.

## Live check (herdr-app 0.1.16, macOS, 2026-11-15)

Appearance switched only through settings.json `"appearance": "light"` and then the original
file put back byte for byte (same SHA-256). Light shot: sidebar, tabs, chat card, inspector and
status bar all in the light palette; badges, the Super-YOLO pill, the Changes counts and the Send
button readable; no dark block left. Idle CPU with a session shown: dark 0.19–0.30 %, light 0.25 %,
Herdr's `main` layout 0.47 % (herdr/PERF.md method, 20 s).

## Not checked

- No light artboard exists, so there is no side-by-side render: the values above are the spec.
- Markdown in the chat (`TextView.markdown`) uses Herdr's theme colours, so it follows the theme;
  code blocks use Herdr's own highlighter colours.
