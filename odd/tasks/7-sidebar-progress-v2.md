# Sidebar per-thread progress v2 (leifermendez/gentle-shell#7)

Objective: the Herdr desktop sidebar answers "what needs me now?" first and "how much is left?" second, one progress bar per thread. Branch `feat/7-sidebar-progress-v2` from `origin/main@803441edd`. Delivery: `ask-on-risk`. Runner: `node --experimental-strip-types --test tests/<file>.test.ts`; suite `pnpm test`.

## Specs

Design source: "Barra lateral · progreso v2 (mejorada)" (`SidebarProgresoV2.dc.html`), quoted verbatim; rendered in #7.

- **S1 Needs-you inbox** — "Arriba de todo, sin importar el workspace: lo bloqueado y lo que espera tu respuesta, con la razón y un botón directo." Every session that waits for the person or is blocked appears in one inbox above all workspaces, with its reason and a direct action button; the inbox hides when nothing waits.
- **S2 The icon is the state** — "El robot se repite en todas las filas y no dice nada. Ahora el icono muestra si avanza, espera, falló o terminó." Legend: "En curso", "Te espera", "Bloqueada", "Terminada", "Sin plan".
- **S3 Three-line card** — "Título y tiempo; después qué sigue o por qué está trabado; abajo la barra con hechos / total. Se lee sin abrir el thread." A thread without a todo list shows "Sin lista de pasos" and no bar.
- **S4 Next step** — "La segunda línea dice qué viene («Siguiente: abrir PR a main») o la razón del bloqueo. El thread activo suma las 7 etapas en puntos."
- **S5 Finished folded** — "Los threads listos se juntan en «2 terminados». La lista muestra solo lo que todavía pide atención."
- **S6 Filters and summary** — "Pestañas Todos / En curso / Te esperan / Listos, y en cada workspace un punto por estado con su número."
- **S7 How long it has waited** — "Cada thread muestra el tiempo desde su último cambio. Si espera o está bloqueado, el tiempo va en ámbar o rojo y cuenta desde que se trabó; en curso, en gris, desde el último avance."
- **S8 Sorted by wait** — "En la bandeja va primero lo que más tiempo lleva trabado. Pasados 30 min, el número se pone en negrita para que no se pierda."
- **S9 Decisions (L2)** — UI copy in English (mapping: Needs you, In progress, Waiting on you, Blocked, Done, No plan, "Next: …", "No step list", "N done"; tabs All / In progress / Waiting / Done). Threads nested under each workspace as in the design (the separate Herdr/TUI sections go; each thread keeps its kind badge where it applies). Stage dots come from the 8 `ODD_PHASES` (`lib/odd-phase.ts`), not 7.
- **Out of scope (verified, L3)** — scheduled/daily threads: Gentle Shell has no such concept. "Stuck since" needs no new feed field: `pendingQuestion.openedAt`, else `updatedAt`.

Assumptions (marked, from the feed in `docs/desktop-feed.md`): state mapping — a choice/questionnaire/prompt question is "Waiting on you"; a consent or a plain blocker is "Blocked"; a plan with every todo done and nothing running is "Done" (also Herdr's `done`); a running turn or background work, or an unfinished plan, is "In progress"; an idle thread with no plan is "No plan". Next step = `summary.next`, else the current todo's title.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S2 S3 S4 S7 S9 | inline | done (5aa0d49a0; Herdr-blocked override in 21a2efbcb) | thread model `herdr/mods/gentle-spaces/threads.js` + `tests/sidebar-threads.test.ts`: RED (module missing) → GREEN 10/10 |
| T2 | S1 S5 S6 S8 S9 | inline | done (5aa0d49a0) | grouping, filters, folding, inbox order in `threads.js`; same test file |
| T3 | S1–S9 | inline | done (21a2efbcb) | `gentle-spaces` view, layout drops the `agents` block; `tests/sidebar-spaces-view.test.ts` RED (old view) → GREEN 10/10; `herdr-app check` passed; synthetic isolated capture reviewed |
| T4 | S9 | inline | done (docs commit) | `herdr/RECIPE.md`, `docs/gentle-shell-desktop.md`, `README.md` |

Route evidence: one dependent behaviour chain in one mod (T2 and T3 build on T1); no Writer-trigger reason (no parallel independent units), so inline.

## Log

- L1 (2026-12-12, user): "issue /delivery-coordinator" with the attached design export; then "/delivery-coordinator"; then "A".
- L2 (2026-12-12, user answer "A" to the gate): "[A] diseño completo: inbox, iconos de estado, ficha de 3 líneas, filtros, plegado y threads bajo cada workspace" with "UI en inglés, threads anidados bajo cada workspace y 8 puntos de etapa ODD".
- L3: verified from code — `needsYouList` (snapshot.js) already orders by `pendingQuestion.openedAt ?? updatedAt`; `lib/desktop-feed.ts` "scheduling" is the feed write scheduler only.
- L4: claim — check `free`, assigned `leifermendez`; verify `unrecorded-claim` (CL8) because the fork has no `status:in-progress` label (the workflow never creates labels) → claim gap. Project board: none linked to the repo → gap.
- L5: verification — focused tests 208/208 (sidebar model + view, manifest, design, lint, mirror, prompt budget), `node scripts/check-types.mjs` no regressions, `herdr-app check herdr/mods/gentle-spaces` passed. Full `pnpm test`: 12539 pass, 15 failures in three files, `installer-posix-bootstrap`, `review-candidate-view` (EACCES on rename in /tmp) and `voice-session`; the same 15 fail on base 803441edd → environmental, not #7.
- L6: quality — BigO headers equal `measure-bigo` (`threads.js` O(n log n) score 2; `main.js` O(n^2) score 1 from the lexical group × thread walks, linear per thread at runtime). Visual check in an isolated Herdr (`HERDR_APP_HOME` + `HOME` in scratch, synthetic snapshots only) found the four tabs truncated at the 260 px sidebar: tabs now size to their content (`flex_auto`). T3 is ~720 changed lines: one view rewrite with its test, kept whole.
- L7: Risk: none — the layout change is the requested S9 nesting; shared `tokens.js` / `snapshot.js` unchanged; `gentle-agents` still ships for other layouts.
- L8: review loop round 1 on 73182043d scored 4/5 with three minor findings, all confirmed and fixed with RED→GREEN in tests/sidebar-spaces-view.test.ts: F1 the All tab now shows its count (#7 asks for tabs "with counts"); F2 view state uses `gentle-spaces.`-prefixed localStorage keys (shared by every mod) and an unknown saved filter falls back to All; F3 agent.next / agent.prev follow the rendered order when spaces are grouped by machine.
