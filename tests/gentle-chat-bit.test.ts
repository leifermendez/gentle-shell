// Bit, the summary mascot of the Herdr chat (odd/tasks/bit-summary-mascot.md S1, S2, S5-S8, S11,
// S12, S14-S16): the pure rules of herdr/mods/gentle-chat/bit.js, with no Herdr host.
import assert from "node:assert/strict";
import test from "node:test";
import {
	BIT_ACTIONS, DEFAULT_POS, DRAG_PX, REFRESH_OPTIONS,
	bitLines, bitLook, bitOf, bubbleAbove, clampPos, createPositions, footerParts, isDrag, nextOpen, panelPos,
	parseCap, providerCells, relativeTime, settingsForm, settingsPayload,
} from "../herdr/mods/gentle-chat/bit.js";

const providers = [
	{ id: "deepseek/deepseek-v4.1-flash", provider: "deepseek", providerName: "DeepSeek", model: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", costPer1M: 0.07, latencyMs: 380, auto: true },
	{ id: "google/gemini-2.5-flash-lite", provider: "google", providerName: "Google", model: "gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite", costPer1M: 0.1, latencyMs: null, auto: false },
];
const bit = (over: Record<string, unknown> = {}) => ({
	state: "green",
	summary: { progress: "4 of 5 todos done, CI green.", task: "#962 · model picker", next: "Review, test, open the PR." },
	updatedAt: 1_000_000, model: { id: "deepseek/deepseek-v4.1-flash", name: "deepseek-v4.1-flash" }, latencyMs: 380, costUsd: 0.0002,
	error: null, capReached: false, spentTodayUsd: 0.01,
	settings: { model: "auto", dailyCapUsd: 2, refresh: "todos" }, providers,
	...over,
});

test("bitOf: Bit shows only when the snapshot carries a bit field (S16)", () => {
	assert.equal(bitOf(null), null);
	assert.equal(bitOf({ updatedAt: "x" }), null);
	assert.equal(bitOf({ bit: null }), null);
	assert.equal(bitOf({ bit: "on" }), null);
	const b = bitOf({ bit: bit() });
	assert.equal(b.state, "green");
	assert.equal(b.summary.task, "#962 · model picker");
	// An unknown state reads as idle; missing lists and settings get the S8 defaults.
	const odd = bitOf({ bit: { state: "dancing" } });
	assert.equal(odd.state, "idle");
	assert.deepEqual(odd.providers, []);
	assert.deepEqual(odd.settings, { model: "auto", dailyCapUsd: 2, refresh: "todos" });
	assert.equal(odd.summary, null);
	assert.equal(odd.capReached, false);
});

test("bitLook: each of the five states has its face, dot tone and motion (S14)", () => {
	assert.deepEqual(bitLook("green"), { face: "bit-green", tone: "ok", motion: "still", label: "All green" });
	assert.deepEqual(bitLook("working"), { face: "bit-working", tone: "accent", motion: "bounce", label: "Working" });
	assert.deepEqual(bitLook("waiting"), { face: "bit-waiting", tone: "warn", motion: "still", label: "Waiting for you" });
	assert.deepEqual(bitLook("failed"), { face: "bit-failed", tone: "err", motion: "still", label: "Something failed" });
	assert.deepEqual(bitLook("idle"), { face: "bit-idle", tone: "faint", motion: "sleep", label: "No activity" });
	assert.deepEqual(bitLook("nonsense"), bitLook("idle"));
});

test("nextOpen: the bubble opens by itself when Bit starts waiting, and otherwise keeps the person's choice (S14)", () => {
	assert.equal(nextOpen("working", "waiting", false), true);
	assert.equal(nextOpen(null, "waiting", false), true);
	// Closed by the person while still waiting: it stays closed.
	assert.equal(nextOpen("waiting", "waiting", false), false);
	assert.equal(nextOpen("waiting", "green", true), true);
	assert.equal(nextOpen("green", "failed", false), false);
	assert.equal(nextOpen("green", "working", true), true);
});

test("isDrag: a press that moves less than a few px is a click, more is a drag", () => {
	assert.equal(DRAG_PX, 4);
	assert.equal(isDrag({ x: 10, y: 10 }, { x: 12, y: 12 }), false);
	assert.equal(isDrag({ x: 10, y: 10 }, { x: 10, y: 14 }), false);
	assert.equal(isDrag({ x: 10, y: 10 }, { x: 15, y: 10 }), true);
	assert.equal(isDrag({ x: 10, y: 10 }, { x: 13, y: 14 }), true);
});

test("clampPos: the avatar stays inside the chat", () => {
	const area = { width: 600, height: 500 };
	assert.deepEqual(clampPos({ left: 24, top: 90 }, area), { left: 24, top: 90 });
	assert.deepEqual(clampPos({ left: -40, top: -10 }, area), { left: 8, top: 8 });
	assert.deepEqual(clampPos({ left: 900, top: 900 }, area), { left: 600 - 76 - 8, top: 500 - 76 - 8 });
	// Before the chat's size is known the position is kept as it is.
	assert.deepEqual(clampPos({ left: 900, top: 3 }, null), { left: 900, top: 3 });
	// A chat smaller than the avatar pins it to the margin.
	assert.deepEqual(clampPos({ left: 50, top: 50 }, { width: 40, height: 40 }), { left: 8, top: 8 });
	assert.deepEqual(DEFAULT_POS, { left: 24, top: 90 });
});

test("bubbleAbove / panelPos: the bubble flips above when there is no room below, the panel stays inside", () => {
	assert.equal(bubbleAbove({ left: 24, top: 90 }, { width: 800, height: 700 }), false);
	assert.equal(bubbleAbove({ left: 24, top: 500 }, { width: 800, height: 700 }), true);
	assert.equal(bubbleAbove({ left: 24, top: 500 }, null), false);
	// The mockup: the panel's left edge is 286 px right of the avatar's, at the avatar's top.
	assert.deepEqual(panelPos({ left: 24, top: 118 }, { width: 1200, height: 900 }), { left: 310, top: 118 });
	assert.deepEqual(panelPos({ left: 300, top: 118 }, { width: 700, height: 900 }), { left: 700 - 440 - 8, top: 118 });
	assert.deepEqual(panelPos({ left: 24, top: 700 }, { width: 1200, height: 900 }), { left: 310, top: 900 - 470 - 8 });
	assert.deepEqual(panelPos({ left: 24, top: 118 }, { width: 300, height: 300 }), { left: 8, top: 8 });
});

function memoryStorage() {
	const m = new Map<string, string>();
	return {
		getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
		setItem: (k: string, v: string) => { m.set(k, String(v)); },
		raw: m,
	};
}

test("createPositions: one position per session, kept in storage across views (S11)", () => {
	const storage = memoryStorage();
	const a = createPositions(storage);
	assert.equal(a.get("s1"), null);
	a.set("s1", { left: 40, top: 200 });
	a.set("s2", { left: 60, top: 300 });
	assert.deepEqual(a.get("s1"), { left: 40, top: 200 });
	const b = createPositions(storage);
	assert.deepEqual(b.get("s1"), { left: 40, top: 200 });
	assert.deepEqual(b.get("s2"), { left: 60, top: 300 });
	assert.equal(b.get("s3"), null);
	assert.equal(b.get(null), null);
	// The key is the mod's own: localStorage is shared by every mod of the app.
	assert.deepEqual([...storage.raw.keys()], ["gentle-chat.bit.positions"]);
});

test("createPositions: two chat views sharing the storage keep each other's positions", () => {
	const storage = memoryStorage();
	const a = createPositions(storage);
	const b = createPositions(storage);
	a.set("s1", { left: 1, top: 1 });
	b.set("s2", { left: 2, top: 2 });
	const c = createPositions(storage);
	assert.deepEqual(c.get("s1"), { left: 1, top: 1 });
	assert.deepEqual(c.get("s2"), { left: 2, top: 2 });
});

test("createPositions: at most 50 sessions are kept, the oldest go first", () => {
	const storage = memoryStorage();
	const p = createPositions(storage);
	for (let i = 0; i < 55; i++) p.set(`s${i}`, { left: i, top: i });
	const again = createPositions(storage);
	assert.equal(again.get("s0"), null);
	assert.equal(again.get("s4"), null);
	assert.deepEqual(again.get("s5"), { left: 5, top: 5 });
	assert.deepEqual(again.get("s54"), { left: 54, top: 54 });
});

test("createPositions: without storage, or with storage that throws or holds garbage, positions live in memory", () => {
	const none = createPositions(null);
	none.set("s1", { left: 1, top: 2 });
	assert.deepEqual(none.get("s1"), { left: 1, top: 2 });
	const broken = createPositions({ getItem() { throw new Error("no storage capability"); }, setItem() { throw new Error("no"); } });
	broken.set("s1", { left: 3, top: 4 });
	assert.deepEqual(broken.get("s1"), { left: 3, top: 4 });
	const junk = memoryStorage();
	junk.setItem("gentle-chat.bit.positions", "{not json");
	assert.equal(createPositions(junk).get("s1"), null);
	junk.setItem("gentle-chat.bit.positions", JSON.stringify({ s1: { left: "x", top: 2 } }));
	assert.equal(createPositions(junk).get("s1"), null);
});

test("relativeTime: the bubble header's age of the summary", () => {
	const now = 10_000_000;
	assert.equal(relativeTime(null, now), null);
	assert.equal(relativeTime(now - 3_000, now), "just now");
	assert.equal(relativeTime(now + 5_000, now), "just now");
	assert.equal(relativeTime(now - 20_000, now), "20 s ago");
	assert.equal(relativeTime(now - 59_000, now), "59 s ago");
	assert.equal(relativeTime(now - 60_000, now), "1 min ago");
	assert.equal(relativeTime(now - 47 * 60_000, now), "47 min ago");
	assert.equal(relativeTime(now - 2 * 3_600_000, now), "2 h ago");
	assert.equal(relativeTime(now - 3 * 86_400_000, now), "3 d ago");
});

test("footerParts: model · latency · cost, without the parts that are unknown (S15)", () => {
	assert.deepEqual(footerParts(bitOf({ bit: bit() })), ["deepseek-v4.1-flash", "380 ms", "$0.0002"]);
	assert.deepEqual(footerParts(bitOf({ bit: bit({ costUsd: 0.0123, latencyMs: 1234.4 }) })), ["deepseek-v4.1-flash", "1234 ms", "$0.012"]);
	assert.deepEqual(footerParts(bitOf({ bit: bit({ costUsd: 0 }) })), ["deepseek-v4.1-flash", "380 ms", "$0"]);
	assert.deepEqual(footerParts(bitOf({ bit: bit({ model: null, latencyMs: null }) })), ["$0.0002"]);
	assert.deepEqual(footerParts(bitOf({ bit: bit({ model: null, latencyMs: null, costUsd: null }) })), []);
});

test("bitLines: the three labelled lines, in English labels (S12, S15)", () => {
	assert.deepEqual(bitLines(bitOf({ bit: bit() })), [
		{ id: "progress", label: "How it's going", text: "4 of 5 todos done, CI green." },
		{ id: "task", label: "Task", text: "#962 · model picker" },
		{ id: "next", label: "Next steps", text: "Review, test, open the PR." },
	]);
	assert.equal(bitLines(bitOf({ bit: bit({ summary: null }) })), null);
});

test("providerCells: provider, model, price per 1M tok, latency or —, the Auto badge (S5-S7)", () => {
	assert.deepEqual(providerCells(providers[0]), { id: "deepseek/deepseek-v4.1-flash", provider: "DeepSeek", model: "deepseek-v4.1-flash", price: "$0.07", latency: "380 ms", auto: true });
	assert.deepEqual(providerCells(providers[1]), { id: "google/gemini-2.5-flash-lite", provider: "Google", model: "gemini-2.5-flash-lite", price: "$0.10", latency: "—", auto: false });
	assert.equal(providerCells({ ...providers[1], costPer1M: 0 }).price, "free");
	assert.equal(providerCells({ ...providers[1], providerName: "" }).provider, "google");
});

test("parseCap: the daily cap in USD, 0 < x <= 100 (S8)", () => {
	assert.deepEqual(parseCap("2"), { ok: true, value: 2 });
	assert.deepEqual(parseCap(" $0.05 "), { ok: true, value: 0.05 });
	assert.deepEqual(parseCap("100"), { ok: true, value: 100 });
	for (const bad of ["0", "-1", "100.01", "abc", "", "1e400"]) {
		assert.deepEqual(parseCap(bad), { ok: false, error: "Enter a daily cap above $0 and up to $100." }, bad);
	}
});

test("settingsForm: the panel starts from the session's settings", () => {
	assert.deepEqual(settingsForm(bitOf({ bit: bit() })), { auto: true, model: "deepseek/deepseek-v4.1-flash", refresh: "todos", cap: "2" });
	const manual = bit({ settings: { model: "google/gemini-2.5-flash-lite", dailyCapUsd: 0.5, refresh: "manual" } });
	assert.deepEqual(settingsForm(bitOf({ bit: manual })), { auto: false, model: "google/gemini-2.5-flash-lite", refresh: "manual", cap: "0.5" });
	assert.deepEqual(settingsForm(bitOf({ bit: { state: "green" } })), { auto: true, model: null, refresh: "todos", cap: "2" });
});

test("settingsPayload: Save sends { model: auto | row id, dailyCapUsd, refresh } (S16)", () => {
	assert.deepEqual(settingsPayload({ auto: true, model: "google/gemini-2.5-flash-lite", refresh: "todos_and_commands", cap: "1.5" }),
		{ ok: true, args: { model: "auto", dailyCapUsd: 1.5, refresh: "todos_and_commands" } });
	assert.deepEqual(settingsPayload({ auto: false, model: "google/gemini-2.5-flash-lite", refresh: "manual", cap: "2" }),
		{ ok: true, args: { model: "google/gemini-2.5-flash-lite", dailyCapUsd: 2, refresh: "manual" } });
	assert.deepEqual(settingsPayload({ auto: false, model: null, refresh: "todos", cap: "2" }), { ok: false, error: "Pick a model, or turn on Cheapest only." });
	assert.deepEqual(settingsPayload({ auto: true, model: null, refresh: "todos", cap: "0" }), { ok: false, error: "Enter a daily cap above $0 and up to $100." });
	assert.deepEqual(settingsPayload({ auto: true, model: null, refresh: "weekly", cap: "2" }), { ok: false, error: "Pick when Bit refreshes." });
});

test("the refresh options and the two desktop actions match the extension's contract (S16)", () => {
	assert.deepEqual(REFRESH_OPTIONS, [
		{ value: "todos", label: "When todos change" },
		{ value: "todos_and_commands", label: "When todos change or a command ends" },
		{ value: "manual", label: "Only on demand" },
	]);
	assert.deepEqual(BIT_ACTIONS, { refresh: "refresh_bit", settings: "set_bit_settings" });
});
