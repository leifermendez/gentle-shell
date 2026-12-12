import assert from "node:assert/strict";
import { test } from "node:test";
import { ODD_PHASES } from "../lib/odd-phase.ts";
import { ODD_STAGES, STATES, FILTERS, threadOf, ago, overdue, matches, counts, dots, inbox, fold } from "../herdr/mods/gentle-spaces/threads.js";

// The sidebar's thread model (#7, odd/tasks/7-sidebar-progress-v2.md): what each thread card says,
// derived from a session's desktop-feed snapshot (docs/desktop-feed.md) or Herdr's agent status.

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60000).toISOString();

const feed = (over: Record<string, unknown> = {}) => ({
	schema: "gentle-shell.desktop-feed/v1",
	updatedAt: at(6),
	activity: { state: "idle", streaming: false, phase: null, blockedLabel: null },
	pendingQuestion: null,
	todo: { items: [], progress: { done: 0, total: 0, open: 0 }, current: null, truncated: false },
	...over,
});
const plan = (done: number, total: number, items: Array<{ title: string; state: string }> = []) => ({
	items: items.map((it, i) => ({ id: String(i + 1), note: null, ...it })),
	progress: { done, total, open: total - done },
	current: items.find((it) => it.state === "in_progress")?.title ?? null,
	truncated: false,
});
const question = (kind: string, minutesAgo: number) => ({ kind, question: "Delete dist/?", toolCallId: "t1", openedAt: at(minutesAgo) });
const need = (reason: string) => ({ kind: "question", word: "Question", reason, id: "t1" });

// S2: the icon is the state.
test("S2: a thread's state follows its snapshot: waiting on you, blocked, in progress, done, no plan", () => {
	const of = (f: Record<string, unknown>, n: unknown = null) => threadOf({ key: "k", title: "T", feed: feed(f), need: n }).state;
	assert.equal(of({ pendingQuestion: question("choice", 12) }, need("Delete dist/?")), "waiting");
	assert.equal(of({ pendingQuestion: question("prompt", 12) }, need("Allow bash?")), "waiting");
	assert.equal(of({ pendingQuestion: question("consent", 12) }, need("Consent")), "blocked");
	assert.equal(of({ activity: { state: "blocked", blockedLabel: "CI red on test:e2e" } }, need("CI red on test:e2e")), "blocked");
	assert.equal(of({ activity: { state: "working", streaming: true } }), "progress");
	assert.equal(of({ activity: { state: "waiting" } }), "progress", "background subagents or jobs still run");
	assert.equal(of({ todo: plan(2, 4) }), "progress", "an unfinished plan is still in progress while idle");
	assert.equal(of({ todo: plan(4, 4) }), "done");
	assert.equal(of({}), "noplan");
	assert.deepEqual(Object.keys(STATES), ["progress", "waiting", "blocked", "done", "noplan"]);
	assert.deepEqual(Object.values(STATES as Record<string, { word: string }>).map((s) => s.word), ["In progress", "Waiting on you", "Blocked", "Done", "No plan"]);
});

test("S2: a Herdr agent with no snapshot takes Herdr's status", () => {
	const of = (status: string) => threadOf({ key: "k", title: "T", herdr: status }).state;
	assert.equal(of("blocked"), "waiting");
	assert.equal(of("working"), "progress");
	assert.equal(of("done"), "done");
	assert.equal(of("idle"), "noplan");
});

test("S2: Herdr's blocked wins over a snapshot that says nothing (a prompt only its terminal shows)", () => {
	const t = threadOf({ key: "k", title: "T", feed: feed({ activity: { state: "working" } }), herdr: "blocked" });
	assert.equal(t.state, "waiting");
	assert.equal(t.line, "Waiting for you in its terminal");
	assert.equal(threadOf({ key: "k", title: "T", feed: feed({ activity: { state: "working" } }), herdr: "working" }).state, "progress");
	assert.deepEqual(Object.values(STATES as Record<string, { tone: string }>).map((s) => s.tone), ["info", "warn", "err", "ok", "faint"], "token names the view paints with");
});

// S3: three-line card: title and time, next or why it is stuck, the bar with done / total.
test("S3: the card carries its title, done / total, and no bar without a plan", () => {
	const t = threadOf({ key: "k", title: "Issue 852 status", feed: feed({ todo: plan(2, 4) }) });
	assert.equal(t.title, "Issue 852 status");
	assert.deepEqual(t.bar, { done: 2, total: 4 });
	assert.equal(threadOf({ key: "k", title: "T", feed: feed() }).bar, null, "no plan: the view writes \"No step list\"");
});

// S4: the second line says what comes next, or why it is stuck; the active thread's stage.
test("S4: the second line is the next step, else the reason it is stuck", () => {
	const next = (f: Record<string, unknown>) => threadOf({ key: "k", title: "T", feed: feed(f) }).line;
	assert.equal(next({ todo: plan(1, 3), bit: { summary: { next: "open PR to main" } } }), "Next: open PR to main");
	assert.equal(next({ todo: plan(1, 3, [{ title: "a", state: "done" }, { title: "run the tests", state: "in_progress" }, { title: "c", state: "pending" }]) }), "Next: run the tests");
	assert.equal(next({ todo: plan(1, 3, [{ title: "a", state: "done" }, { title: "export SVG", state: "pending" }]) }), "Next: export SVG");
	assert.equal(next({ activity: { state: "working", label: "Working · 2 agents" } }), "Working · 2 agents");
	const stuck = threadOf({ key: "k", title: "T", feed: feed({ todo: plan(1, 3), bit: { summary: { next: "x" } }, pendingQuestion: question("choice", 3) }), need: need("Delete dist/?") });
	assert.equal(stuck.line, "Delete dist/?", "a stuck thread says why, not what comes next");
});

test("S4/S9: the stage dots are the 8 ODD phases, the thread's own one marked", () => {
	assert.deepEqual(ODD_STAGES, [...ODD_PHASES]);
	assert.equal(ODD_STAGES.length, 8);
	assert.equal(threadOf({ key: "k", title: "T", feed: feed({ activity: { state: "working", phase: "implementing" } }) }).stage, 5);
	assert.equal(threadOf({ key: "k", title: "T", feed: feed() }).stage, -1);
});

// S7: how long it has waited.
test("S7: a stuck thread counts from when it got stuck; an advancing one from its last change", () => {
	const waiting = threadOf({ key: "k", title: "T", feed: feed({ updatedAt: at(1), pendingQuestion: question("choice", 12) }), need: need("q") });
	assert.equal(waiting.since, NOW - 12 * 60000);
	assert.equal(waiting.tone, "warn");
	const blocked = threadOf({ key: "k", title: "T", feed: feed({ updatedAt: at(38), activity: { state: "blocked", blockedLabel: "CI red" } }), need: need("CI red") });
	assert.equal(blocked.since, NOW - 38 * 60000);
	assert.equal(blocked.tone, "err");
	const going = threadOf({ key: "k", title: "T", feed: feed({ updatedAt: at(6), activity: { state: "working" } }) });
	assert.equal(going.since, NOW - 6 * 60000);
	assert.equal(going.tone, "muted");
	assert.equal(threadOf({ key: "k", title: "T", herdr: "working" }).since, null, "no snapshot, no time");
	assert.deepEqual([ago(NOW - 30000, NOW), ago(NOW - 2 * 60000, NOW), ago(NOW - 38 * 60000, NOW), ago(NOW - 70 * 60000, NOW), ago(NOW - 26 * 3600000, NOW), ago(null, NOW)], ["now", "2m", "38m", "1h", "1d", ""]);
});

// S8: the inbox, longest stuck first; bold after 30 minutes.
test("S8: the inbox holds waiting and blocked threads, the longest stuck first; 30 min makes it overdue", () => {
	const t = (key: string, f: Record<string, unknown>, n: unknown = null) => threadOf({ key, title: key, feed: feed(f), need: n });
	const list = [
		t("going", { activity: { state: "working" } }),
		t("q12", { pendingQuestion: question("choice", 12) }, need("q")),
		t("ci38", { updatedAt: at(38), activity: { state: "blocked" } }, need("CI red")),
		threadOf({ key: "herdr", title: "herdr", herdr: "blocked" }),
	];
	assert.deepEqual(inbox(list).map((x) => x.key), ["ci38", "q12", "herdr"], "unknown wait time goes last");
	assert.equal(overdue(NOW - 30 * 60000, NOW), true);
	assert.equal(overdue(NOW - 29 * 60000, NOW), false);
	assert.equal(overdue(null, NOW), false);
});

// S5: finished threads fold into "N done".
test("S5: under All, done threads fold away; under Done they are the list", () => {
	const list = [threadOf({ key: "a", title: "a", feed: feed({ todo: plan(4, 4) }) }), threadOf({ key: "b", title: "b", feed: feed({ todo: plan(1, 4) }) }), threadOf({ key: "c", title: "c", herdr: "done" })];
	assert.deepEqual(fold(list, "all"), { shown: [list[1]], folded: [list[0], list[2]] });
	assert.deepEqual(fold(list, "done"), { shown: [list[0], list[2]], folded: [] });
	assert.deepEqual(fold(list, "progress"), { shown: [list[1]], folded: [] });
});

// S6: tabs All / In progress / Waiting / Done, and a dot per state on each workspace.
test("S6: the tabs filter by state and count; a workspace shows one dot per open state", () => {
	assert.deepEqual(FILTERS.map((f) => [f.id, f.label]), [["all", "All"], ["progress", "In progress"], ["waiting", "Waiting"], ["done", "Done"]]);
	const list = [
		threadOf({ key: "p1", title: "p1", feed: feed({ activity: { state: "working" } }) }),
		threadOf({ key: "p2", title: "p2", feed: feed({ todo: plan(1, 2) }) }),
		threadOf({ key: "w", title: "w", feed: feed({ pendingQuestion: question("choice", 1) }), need: need("q") }),
		threadOf({ key: "b", title: "b", feed: feed({ activity: { state: "blocked" } }), need: need("x") }),
		threadOf({ key: "d", title: "d", herdr: "done" }),
		threadOf({ key: "n", title: "n", feed: feed() }),
	];
	assert.deepEqual(counts(list), { all: 6, progress: 2, waiting: 2, done: 1 }, "Waiting counts waiting on you and blocked");
	assert.deepEqual(list.filter((t) => matches(t, "waiting")).map((t) => t.key), ["w", "b"]);
	assert.deepEqual(list.filter((t) => matches(t, "all")).length, 6);
	assert.deepEqual(dots(list), [["progress", 2], ["waiting", 1], ["blocked", 1]]);
	assert.deepEqual(dots([list[4], list[5]]), [], "done and no-plan threads add no dot");
});
