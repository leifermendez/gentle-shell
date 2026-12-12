// LAYER: Domain
// Contains: the sidebar thread card, its state, filters, inbox order and folding
// Rules: pure; reads a session snapshot or a Herdr status, never the host.
// BigO: O(n log n) score:2
// keywords: [ThreadCard, ThreadState, Inbox, ThreadFilter]
// GOAL: Say what each thread needs and how much is left, the same for the view and the tests.
//
// The sidebar's threads (#7, design "Barra lateral · progreso v2"): what each thread card says,
// from its session snapshot (docs/desktop-feed.md) or, for a Herdr agent with none, Herdr's own
// status. Pure: no host calls, so the view (main.js) and the tests read the same rules.
//
// State (the card's icon): waiting on you (a question or permission prompt), blocked (a consent or
// a blocker), in progress (its turn or background work runs, or its plan is unfinished), done (every
// step done and nothing runs; Herdr's done), no plan (idle, no step list).

// lib/odd-phase.ts ODD_PHASES, in order: the active thread's stage dots (tests keep them equal).
export const ODD_STAGES = ["authorizing", "exploring", "researching", "deciding", "planning", "implementing", "checking", "closing"];

// Each state's word and the token tone the view paints it with.
export const STATES = {
  progress: { word: "In progress", tone: "info" },
  waiting: { word: "Waiting on you", tone: "warn" },
  blocked: { word: "Blocked", tone: "err" },
  done: { word: "Done", tone: "ok" },
  noplan: { word: "No plan", tone: "faint" },
};

// The tabs: Waiting holds what waits on you and what is blocked (the inbox's threads).
export const FILTERS = [
  { id: "all", label: "All" },
  { id: "progress", label: "In progress" },
  { id: "waiting", label: "Waiting" },
  { id: "done", label: "Done" },
];

// A stuck thread's time turns bold past this.
export const OVERDUE_MS = 30 * 60000;

const HERDR_STATE = { blocked: "waiting", working: "progress", done: "done" };
const ms = (v) => (typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN);
const known = (v) => (Number.isFinite(ms(v)) ? ms(v) : null);

function feedState(f) {
  const q = f.pendingQuestion;
  const a = f.activity ?? {};
  if (q) return q.kind === "consent" ? "blocked" : "waiting";
  if (a.state === "blocked") return "blocked";
  if (a.state === "working" || a.state === "waiting" || a.streaming) return "progress";
  const p = f.todo?.progress;
  if (!p?.total) return "noplan";
  return (p.open ?? p.total - p.done) > 0 ? "progress" : "done";
}

// What comes next: Bit's next step, else the step in progress, else the first pending one.
function nextStep(f) {
  const items = Array.isArray(f.todo?.items) ? f.todo.items : [];
  return f.bit?.summary?.next || f.todo?.current || items.find((it) => it.state === "pending")?.title || null;
}

// The second line: why a stuck thread waits, else what comes next, else what it is doing.
function lineOf(feed, need, stuck) {
  if (stuck) return need?.reason || feed?.activity?.blockedLabel || "Waiting for you in its terminal";
  const next = feed ? nextStep(feed) : null;
  if (next) return `Next: ${next}`;
  return feed?.activity?.label || "";
}

// Since when: a stuck thread from when it got stuck (its open question), else its last change.
function sinceOf(feed, stuck) {
  if (!feed) return null;
  const opened = stuck ? known(feed.pendingQuestion?.openedAt) : null;
  return opened ?? known(feed.updatedAt);
}

// { key, title, feed, herdr, need } → the card. `need` is snapshot.js needsYou(feed) (the reason a
// stuck thread waits); `herdr` is the Herdr agent status. Herdr's blocked wins over a snapshot that
// says nothing (a prompt only its terminal shows), as snapshot.js needsYouList counts it.
export function threadOf({ key, title, feed = null, herdr = null, need = null }) {
  const own = feed ? feedState(feed) : HERDR_STATE[herdr] ?? "noplan";
  const state = herdr === "blocked" && own !== "blocked" ? "waiting" : own;
  const stuck = state === "waiting" || state === "blocked";
  const p = feed?.todo?.progress;
  const total = Number(p?.total) || 0;
  return {
    key,
    title,
    state,
    word: STATES[state].word,
    tone: stuck ? STATES[state].tone : "muted",
    line: lineOf(feed, need, stuck),
    bar: total > 0 ? { done: Math.min(Number(p.done) || 0, total), total } : null,
    stage: ODD_STAGES.indexOf(feed?.activity?.phase ?? ""),
    since: sinceOf(feed, stuck),
  };
}

// "now", "38m", "1h", "1d"; "" when the time is unknown.
export function ago(since, now) {
  if (since === null || since === undefined) return "";
  const min = Math.floor(Math.max(0, now - since) / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  if (min < 1440) return `${Math.floor(min / 60)}h`;
  return `${Math.floor(min / 1440)}d`;
}

export const overdue = (since, now) => since !== null && since !== undefined && now - since >= OVERDUE_MS;

export function matches(t, filter) {
  if (filter === "waiting") return t.state === "waiting" || t.state === "blocked";
  if (filter === "progress" || filter === "done") return t.state === filter;
  return true;
}

export function counts(threads) {
  const out = { all: threads.length, progress: 0, waiting: 0, done: 0 };
  for (const t of threads) for (const f of ["progress", "waiting", "done"]) if (matches(t, f)) out[f]++;
  return out;
}

// A workspace's summary: one [state, count] per open state that has threads, in legend order.
export function dots(threads) {
  const n = { progress: 0, waiting: 0, blocked: 0 };
  for (const t of threads) if (t.state in n) n[t.state]++;
  return Object.entries(n).filter(([, k]) => k > 0);
}

// The inbox: waiting and blocked threads, the longest stuck first, an unknown time last.
export function inbox(threads) {
  const unknown = (t) => (t.since === null ? 1 : 0);
  return threads.filter((t) => matches(t, "waiting")).sort((x, y) => unknown(x) - unknown(y) || (x.since ?? 0) - (y.since ?? 0));
}

// A workspace's list for a tab: under All, done threads fold into "N done"; other tabs filter.
export function fold(threads, filter) {
  if (filter !== "all") return { shown: threads.filter((t) => matches(t, filter)), folded: [] };
  return { shown: threads.filter((t) => t.state !== "done"), folded: threads.filter((t) => t.state === "done") };
}
