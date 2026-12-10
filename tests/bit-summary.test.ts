import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
	BIT_SUMMARY_SCHEMA,
	BIT_SUMMARY_USAGE_SCHEMA,
	DEFAULT_BIT_SUMMARY_SETTINGS,
	isBitSummarySettings,
	readBitSummaryUsage,
	recordBitSummaryUsage,
	resolveBitSummarySettings,
	writeBitSummarySettings,
} from "../lib/bit-summary-store.ts";
import { BIT_SYSTEM_PROMPT, bitProviders, bitState, parseBitSummary, resolveBitModel } from "../lib/bit-summary.ts";
import { BIT_IDLE_MS, BIT_THROTTLE_MS, createBitSummaryEngine, type BitEngineOptions, type BitModelCall } from "../lib/bit-summary-engine.ts";
import { createBitPrCache, readBitPrState, type BitCommandRunner } from "../lib/bit-summary-pr.ts";
import { localDayKey } from "../lib/stats-collector.ts";
import type { DesktopFeedTimers } from "../lib/desktop-feed.ts";

// odd/tasks/bit-summary-mascot.md T1 (S3-S10, S12, S14, S16): the extension side of Bit.

const T0 = new Date(2026, 11, 10, 11, 0, 0).getTime();
const tick = () => new Promise((resolve) => setImmediate(resolve));
const homes: string[] = [];
const configHome = () => { const home = mkdtempSync(join(tmpdir(), "bit-summary-")); homes.push(home); return home; };
after(() => { for (const home of homes) rmSync(home, { recursive: true, force: true }); });

/** Timers that fire when the fake clock reaches them. */
function fakeClock(start = T0) {
	let now = start;
	let next = 0;
	const pending = new Map<number, { at: number; fn: () => void }>();
	const timers: DesktopFeedTimers = {
		set(fn, ms) { next += 1; pending.set(next, { at: now + ms, fn }); return next; },
		clear(handle) { pending.delete(handle as number); },
	};
	return {
		timers,
		now: () => now,
		async advance(ms: number) {
			now += ms;
			for (const [id, timer] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
				if (timer.at > now || !pending.has(id)) continue;
				pending.delete(id);
				timer.fn();
			}
			await tick();
			await tick();
		},
	};
}

const MODELS = [
	{ provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 } },
	{ provider: "openai", id: "gpt-5-nano", name: "GPT-5 nano", cost: { input: 0.05, output: 0.4, cacheRead: 0, cacheWrite: 0 } },
	{ provider: "google", id: "gemini-flash-lite", name: "Gemini Flash Lite", cost: { input: 0.1, output: 0.35, cacheRead: 0, cacheWrite: 0 } },
];

const REPLY = JSON.stringify({ progress: "2 of 3 todos done, CI green", task: "Bit mascot #1", next: "test, review, merge" });

function engineHarness(options: Partial<BitEngineOptions> & { home?: string } = {}) {
	const clock = fakeClock();
	const home = options.home ?? configHome();
	const calls: Array<{ model: string; systemPrompt: string; prompt: string }> = [];
	let changes = 0;
	const call: BitModelCall = async (model, context) => {
		calls.push({ model: model.id, ...context });
		return { text: REPLY, costUsd: 0.001 };
	};
	const engine = createBitSummaryEngine({
		now: clock.now,
		timers: clock.timers,
		configHome: home,
		models: () => MODELS,
		call,
		input: () => ({ todo: { tasks: [{ id: 1, title: "Write tests", status: "done" }, { id: 2, title: "Build Bit", status: "in_progress" }], nextId: 3, updatedTurn: 1 }, lastReply: "Done with the store." }),
		onChange: () => { changes += 1; },
		...options,
	});
	return { engine, clock, calls, home, get changes() { return changes; } };
}

const VIEW = { waiting: false, failed: false, working: false, error: null };

// ---- Settings store (S8, S16) ----

test("S16: settings default to auto, 2 USD and todos when the file is missing", () => {
	const home = configHome();
	const resolved = resolveBitSummarySettings({ configHome: home });
	assert.deepEqual(resolved.settings, { model: "auto", dailyCapUsd: 2, refresh: "todos" });
	assert.deepEqual(DEFAULT_BIT_SUMMARY_SETTINGS, { model: "auto", dailyCapUsd: 2, refresh: "todos" });
	assert.equal(resolved.source, "default");
	assert.equal(resolved.file, join(home, "bit-summary.json"));
});

test("S16: settings are validated strictly", () => {
	assert.equal(isBitSummarySettings({ model: "auto", dailyCapUsd: 2, refresh: "todos" }), true);
	assert.equal(isBitSummarySettings({ model: "openai/gpt-5-nano", dailyCapUsd: 100, refresh: "manual" }), true);
	assert.equal(isBitSummarySettings({ model: "openrouter/anthropic/claude", dailyCapUsd: 0.5, refresh: "todos_and_commands" }), true);
	for (const bad of [
		{ model: "auto", dailyCapUsd: 0, refresh: "todos" },
		{ model: "auto", dailyCapUsd: 100.01, refresh: "todos" },
		{ model: "auto", dailyCapUsd: Number.NaN, refresh: "todos" },
		{ model: "auto", dailyCapUsd: "2", refresh: "todos" },
		{ model: "gpt-5-nano", dailyCapUsd: 2, refresh: "todos" },
		{ model: "openai/", dailyCapUsd: 2, refresh: "todos" },
		{ model: "open ai/x", dailyCapUsd: 2, refresh: "todos" },
		{ model: "auto", dailyCapUsd: 2, refresh: "always" },
		{ model: "auto", dailyCapUsd: 2 },
		{ model: "auto", dailyCapUsd: 2, refresh: "todos", extra: true },
		null,
		[],
	]) assert.equal(isBitSummarySettings(bad), false, JSON.stringify(bad));
});

test("S16: a written setting round-trips through an atomic 0600 file with its schema", () => {
	const home = configHome();
	const path = writeBitSummarySettings({ model: "openai/gpt-5-nano", dailyCapUsd: 5, refresh: "manual" }, { configHome: home });
	assert.equal(path, join(home, "bit-summary.json"));
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { schema: BIT_SUMMARY_SCHEMA, model: "openai/gpt-5-nano", dailyCapUsd: 5, refresh: "manual" });
	if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.deepEqual(readdirSync(home), ["bit-summary.json"]);
	assert.deepEqual(resolveBitSummarySettings({ configHome: home }).settings, { model: "openai/gpt-5-nano", dailyCapUsd: 5, refresh: "manual" });
	assert.throws(() => writeBitSummarySettings({ model: "auto", dailyCapUsd: 0, refresh: "todos" } as never, { configHome: home }), TypeError);
});

test("S16: a malformed settings file reads as defaults and is never overwritten", () => {
	const home = configHome();
	writeFileSync(join(home, "bit-summary.json"), JSON.stringify({ schema: BIT_SUMMARY_SCHEMA, model: "auto", dailyCapUsd: -1, refresh: "todos" }));
	const resolved = resolveBitSummarySettings({ configHome: home });
	assert.equal(resolved.malformed, true);
	assert.deepEqual(resolved.settings, DEFAULT_BIT_SUMMARY_SETTINGS);
	assert.throws(() => writeBitSummarySettings({ model: "auto", dailyCapUsd: 3, refresh: "todos" }, { configHome: home }));
});

// ---- Usage store (S6, S8) ----

test("S8: today's spend accumulates per local day and resets on the next day", () => {
	const home = configHome();
	recordBitSummaryUsage({ modelId: "openai/gpt-5-nano", costUsd: 0.25, latencyMs: 800 }, T0, { configHome: home });
	const usage = recordBitSummaryUsage({ modelId: "openai/gpt-5-nano", costUsd: 0.5, latencyMs: 1200 }, T0 + 1000, { configHome: home });
	assert.equal(usage.day, localDayKey(T0));
	assert.equal(usage.spentUsd, 0.75);
	const file = JSON.parse(readFileSync(join(home, "bit-summary-usage.json"), "utf8"));
	assert.equal(file.schema, BIT_SUMMARY_USAGE_SCHEMA);
	if (process.platform !== "win32") assert.equal(statSync(join(home, "bit-summary-usage.json")).mode & 0o777, 0o600);
	const tomorrow = readBitSummaryUsage(T0 + 24 * 3600_000, { configHome: home });
	assert.equal(tomorrow.spentUsd, 0);
	assert.equal(tomorrow.latency["openai/gpt-5-nano"], 1000, "latency survives the day change");
});

test("S6: latency is the moving average of the last calls per model", () => {
	const home = configHome();
	let usage = readBitSummaryUsage(T0, { configHome: home });
	assert.equal(usage.latency["openai/gpt-5-nano"], undefined);
	for (const ms of [100, 100, 100, 100, 100, 600]) usage = recordBitSummaryUsage({ modelId: "openai/gpt-5-nano", costUsd: 0, latencyMs: ms }, T0, { configHome: home });
	assert.equal(usage.latency["openai/gpt-5-nano"], 200, "the oldest of six samples fell out of the window of five");
});

// ---- Providers and Auto (S5-S7) ----

test("S7: Auto picks the cheapest connected model by input + output price per 1M tokens", () => {
	const providers = bitProviders(MODELS, () => null, (provider) => provider.toUpperCase());
	// A tie with no measured latency keeps the registry order.
	assert.deepEqual(providers.map((entry) => [entry.id, entry.costPer1M, entry.auto]), [
		["anthropic/claude-haiku-4-5", 6, false],
		["openai/gpt-5-nano", 0.45, true],
		["google/gemini-flash-lite", 0.45, false],
	]);
	assert.deepEqual(providers[1], { id: "openai/gpt-5-nano", provider: "openai", providerName: "OPENAI", model: "gpt-5-nano", name: "GPT-5 nano", costPer1M: 0.45, latencyMs: null, auto: true });
});

test("S7: ties are broken by measured latency, and an unknown latency sorts after a known one", () => {
	const latency = { "openai/gpt-5-nano": 900, "google/gemini-flash-lite": 300 } as Record<string, number>;
	assert.equal(bitProviders(MODELS, (id) => latency[id] ?? null).find((entry) => entry.auto)?.id, "google/gemini-flash-lite");
	assert.equal(bitProviders(MODELS, (id) => (id === "google/gemini-flash-lite" ? 300 : null)).find((entry) => entry.auto)?.id, "google/gemini-flash-lite");
	assert.equal(bitProviders(MODELS, (id) => (id === "openai/gpt-5-nano" ? 300 : null)).find((entry) => entry.auto)?.id, "openai/gpt-5-nano");
	assert.equal(bitProviders([], () => null).length, 0);
});

test("S5: a named model is used when connected, else Auto", () => {
	const providers = bitProviders(MODELS, () => null);
	assert.equal(resolveBitModel("anthropic/claude-haiku-4-5", providers)?.id, "anthropic/claude-haiku-4-5");
	assert.equal(resolveBitModel("auto", providers)?.id, "openai/gpt-5-nano");
	assert.equal(resolveBitModel("mistral/gone", providers)?.id, "openai/gpt-5-nano");
	assert.equal(resolveBitModel("auto", []), undefined);
});

// ---- State priority (S14, S16) ----

test("S16: waiting > failed > working > idle > green", () => {
	assert.equal(bitState({ waiting: true, failed: true, working: true, idle: true }), "waiting");
	assert.equal(bitState({ waiting: false, failed: true, working: true, idle: true }), "failed");
	assert.equal(bitState({ waiting: false, failed: false, working: true, idle: true }), "working");
	assert.equal(bitState({ waiting: false, failed: false, working: false, idle: true }), "idle");
	assert.equal(bitState({ waiting: false, failed: false, working: false, idle: false }), "green");
});

// ---- Reply parsing (S3) ----

test("S3: the reply is read as exactly three short fields, even inside a code fence", () => {
	assert.deepEqual(parseBitSummary(REPLY), { progress: "2 of 3 todos done, CI green", task: "Bit mascot #1", next: "test, review, merge" });
	assert.deepEqual(parseBitSummary("Sure!\n```json\n" + REPLY + "\n```"), { progress: "2 of 3 todos done, CI green", task: "Bit mascot #1", next: "test, review, merge" });
	assert.equal(parseBitSummary("not json"), undefined);
	assert.equal(parseBitSummary(JSON.stringify({ progress: "x", task: "y" })), undefined);
	assert.equal(parseBitSummary(JSON.stringify({ progress: "x", task: "y", next: 3 })), undefined);
	assert.equal(parseBitSummary(JSON.stringify({ progress: "a".repeat(500), task: "y", next: "z" }))!.progress.length <= 160, true);
});

// ---- Engine: inputs (S3, S12) ----

test("S3: only the todos, the last reply (clipped) and the PR state reach the model", async () => {
	const runner: BitCommandRunner = async (command) => command === "gh"
		? { code: 0, stdout: JSON.stringify({ number: 7, title: "feat: Bit" }) }
		: { code: 0, stdout: JSON.stringify({ pulls: [{ number: 7, title: "feat: Bit", state: "green", failedChecks: [], reviewState: null, body: "secret body" }] }) };
	const clock = fakeClock();
	const h = engineHarness({
		now: clock.now,
		timers: clock.timers,
		input: () => ({ todo: { tasks: [{ id: 1, title: "Write tests", status: "done", note: "private note" }], nextId: 2, updatedTurn: 1 }, lastReply: `Done. ${"x".repeat(5000)}` }),
		pr: createBitPrCache({ cwd: "/repo", run: runner, now: clock.now }),
	});
	assert.equal(h.engine.trigger("todos"), "started");
	await clock.advance(0);
	assert.equal(h.calls.length, 1);
	assert.equal(h.calls[0]!.systemPrompt, BIT_SYSTEM_PROMPT);
	const sent = JSON.parse(h.calls[0]!.prompt);
	assert.deepEqual(Object.keys(sent).sort(), ["lastReply", "pr", "todos"]);
	assert.deepEqual(sent.todos, { items: [{ title: "Write tests", state: "done" }], progress: { done: 1, total: 1, open: 0 } });
	assert.ok(sent.lastReply.startsWith("Done. ") && sent.lastReply.length <= 1500);
	assert.deepEqual(sent.pr, { number: 7, title: "feat: Bit", state: "green", failedChecks: [], reviewState: null });
	assert.doesNotMatch(h.calls[0]!.prompt, /private note|secret body/);
});

test("S12: the system prompt asks for the conversation's language and a terse three-field answer", () => {
	assert.match(BIT_SYSTEM_PROMPT, /Bit/);
	assert.match(BIT_SYSTEM_PROMPT, /distracted/);
	assert.match(BIT_SYSTEM_PROMPT, /"progress"/);
	assert.match(BIT_SYSTEM_PROMPT, /"task"/);
	assert.match(BIT_SYSTEM_PROMPT, /"next"/);
	assert.match(BIT_SYSTEM_PROMPT, /three verbs/);
	assert.match(BIT_SYSTEM_PROMPT, /language/);
});

// ---- Engine: summary, usage and errors ----

test("S6/S16: a summary records its model, latency and cost, and the day's spend", async () => {
	const clock = fakeClock();
	const h = engineHarness({
		now: clock.now,
		timers: clock.timers,
		call: async () => { await clock.advance(700); return { text: REPLY, costUsd: 0.002 }; },
	});
	h.engine.trigger("manual");
	await clock.advance(0);
	const view = h.engine.view(VIEW);
	assert.deepEqual(view.summary, { progress: "2 of 3 todos done, CI green", task: "Bit mascot #1", next: "test, review, merge" });
	assert.deepEqual(view.model, { id: "openai/gpt-5-nano", name: "GPT-5 nano" });
	assert.equal(view.latencyMs, 700);
	assert.equal(view.costUsd, 0.002);
	assert.equal(view.spentTodayUsd, 0.002);
	assert.equal(view.updatedAt, T0 + 700);
	assert.equal(view.error, null);
	assert.equal(view.providers.find((entry) => entry.id === "openai/gpt-5-nano")?.latencyMs, 700);
	assert.ok(h.changes > 0, "a new summary schedules a snapshot write");
});

test("S3: an unreadable reply sets the error and keeps the previous summary", async () => {
	const clock = fakeClock();
	let text = REPLY;
	const h = engineHarness({ now: clock.now, timers: clock.timers, call: async () => ({ text, costUsd: 0 }) });
	h.engine.trigger("manual");
	await clock.advance(0);
	text = "I cannot do that";
	await clock.advance(BIT_THROTTLE_MS);
	h.engine.trigger("manual");
	await clock.advance(0);
	const view = h.engine.view(VIEW);
	assert.equal(view.summary?.task, "Bit mascot #1");
	assert.match(view.error ?? "", /summary/i);
});

test("S3: a failed model call sets a short error and never throws", async () => {
	const h = engineHarness({ call: async () => { throw new Error("401 unauthorized"); } });
	h.engine.trigger("manual");
	await tick();
	await tick();
	const view = h.engine.view(VIEW);
	assert.equal(view.summary, null);
	assert.ok(view.error && view.error.length <= 200);
});

// ---- Engine: gates (S8, S9, S14) ----

test("S9: never more than one call every 30 s; triggers inside the window coalesce into one call", async () => {
	const h = engineHarness();
	assert.equal(h.engine.trigger("todos"), "started");
	await h.clock.advance(0);
	assert.equal(h.calls.length, 1);
	assert.equal(h.engine.trigger("todos"), "queued");
	assert.equal(h.engine.trigger("manual"), "queued");
	await h.clock.advance(BIT_THROTTLE_MS - 1);
	assert.equal(h.calls.length, 1);
	await h.clock.advance(1);
	assert.equal(h.calls.length, 2, "the queued triggers ran once when the window opened");
	await h.clock.advance(BIT_THROTTLE_MS * 3);
	assert.equal(h.calls.length, 2, "nothing more was asked");
});

test("S14: no call after 15 min without activity; activity wakes Bit", async () => {
	const h = engineHarness();
	await h.clock.advance(BIT_IDLE_MS);
	assert.equal(h.engine.view(VIEW).state, "idle");
	assert.equal(h.engine.trigger("manual"), "idle");
	await h.clock.advance(0);
	assert.equal(h.calls.length, 0);
	h.engine.activity();
	assert.equal(h.engine.view(VIEW).state, "green");
	assert.equal(h.engine.trigger("manual"), "started");
	await h.clock.advance(0);
	assert.equal(h.calls.length, 1);
});

test("S14: a working session is not idle however long since its last event", async () => {
	const h = engineHarness({ busy: () => true });
	await h.clock.advance(BIT_IDLE_MS * 2);
	assert.equal(h.engine.trigger("manual"), "started");
});

test("S14: going idle schedules a snapshot write", async () => {
	const h = engineHarness();
	const before = h.changes;
	await h.clock.advance(BIT_IDLE_MS);
	assert.ok(h.changes > before);
});

test("S8: no call once today's spend reached the daily cap", async () => {
	const home = configHome();
	recordBitSummaryUsage({ modelId: "openai/gpt-5-nano", costUsd: 2, latencyMs: 500 }, T0, { configHome: home });
	const h = engineHarness({ home });
	assert.equal(h.engine.trigger("manual"), "cap");
	await h.clock.advance(0);
	assert.equal(h.calls.length, 0);
	const view = h.engine.view(VIEW);
	assert.equal(view.capReached, true);
	assert.equal(view.spentTodayUsd, 2);
});

test("S8: a call that crosses the cap stops the next one", async () => {
	const h = engineHarness({ call: async () => ({ text: REPLY, costUsd: 2.5 }) });
	h.engine.trigger("manual");
	await h.clock.advance(0);
	assert.equal(h.engine.view(VIEW).capReached, true);
	await h.clock.advance(BIT_THROTTLE_MS);
	assert.equal(h.engine.trigger("manual"), "cap");
});

test("S9: the refresh setting decides which triggers call the model", async () => {
	const manual = configHome();
	writeBitSummarySettings({ model: "auto", dailyCapUsd: 2, refresh: "manual" }, { configHome: manual });
	const m = engineHarness({ home: manual });
	assert.equal(m.engine.trigger("todos"), "off");
	assert.equal(m.engine.trigger("command"), "off");
	assert.equal(m.engine.trigger("manual"), "started");

	const todos = engineHarness();
	assert.equal(todos.engine.trigger("command"), "off");
	assert.equal(todos.engine.trigger("todos"), "started");

	const both = configHome();
	writeBitSummarySettings({ model: "auto", dailyCapUsd: 2, refresh: "todos_and_commands" }, { configHome: both });
	const b = engineHarness({ home: both });
	assert.equal(b.engine.trigger("command"), "started");
});

test("S5: the summary uses the configured model, and saved settings apply at once", async () => {
	const h = engineHarness();
	h.engine.saveSettings({ model: "anthropic/claude-haiku-4-5", dailyCapUsd: 3, refresh: "todos" });
	assert.deepEqual(resolveBitSummarySettings({ configHome: h.home }).settings, { model: "anthropic/claude-haiku-4-5", dailyCapUsd: 3, refresh: "todos" });
	assert.deepEqual(h.engine.view(VIEW).settings, { model: "anthropic/claude-haiku-4-5", dailyCapUsd: 3, refresh: "todos" });
	h.engine.trigger("manual");
	await h.clock.advance(0);
	assert.equal(h.calls[0]!.model, "anthropic/claude-haiku-4-5");
});

test("S5: no connected model leaves an error and no call", async () => {
	const h = engineHarness({ models: () => [] });
	h.engine.trigger("manual");
	await h.clock.advance(0);
	assert.equal(h.calls.length, 0);
	assert.match(h.engine.view(VIEW).error ?? "", /model/i);
});

test("S16: the view carries the feed's failed state and its error line", () => {
	const h = engineHarness();
	const view = h.engine.view({ waiting: false, failed: true, working: true, error: "Command failed: npm test" });
	assert.equal(view.state, "failed");
	assert.equal(view.error, "Command failed: npm test");
	assert.equal(h.engine.view({ waiting: true, failed: true, working: true, error: "x" }).state, "waiting");
	assert.equal(h.engine.view({ ...VIEW, working: true }).state, "working");
	assert.equal(h.engine.view(VIEW).state, "green");
});

// ---- PR / CI state (S10) ----

function runnerFor(answers: { gh?: { code: number; stdout: string }; daily?: { code: number; stdout: string } }) {
	const seen: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
	const run: BitCommandRunner = async (command, args, options) => {
		seen.push({ command, args, cwd: options.cwd });
		const answer = command === "gh" ? answers.gh : answers.daily;
		if (!answer) throw new Error("not found");
		return answer;
	};
	return { run, seen };
}

test("S10: the branch's PR is found with gh, then read from bbc daily", async () => {
	const { run, seen } = runnerFor({
		gh: { code: 0, stdout: JSON.stringify({ number: 12, title: "feat: Bit" }) },
		// bbc daily exits non-zero when its audit fails; its JSON still answers.
		daily: { code: 1, stdout: JSON.stringify({ pulls: [{ number: 3, state: "green" }, { number: 12, title: "feat: Bit", state: "failing", failedChecks: ["test (ubuntu)"], reviewState: "CHANGES_REQUESTED", pendingChecks: 0 }] }) },
	});
	assert.deepEqual(await readBitPrState("/repo", run), { number: 12, title: "feat: Bit", state: "failing", failedChecks: ["test (ubuntu)"], reviewState: "CHANGES_REQUESTED" });
	assert.deepEqual(seen, [
		{ command: "gh", args: ["pr", "view", "--json", "number,title"], cwd: "/repo" },
		{ command: "npx", args: ["-y", "@bbcsoftwarefactory/cli", "daily", "--number", "12", "--json", "--no-fetch"], cwd: "/repo" },
	]);
});

test("S10: no PR, a missing gh or an unreadable report is no PR state", async () => {
	assert.equal(await readBitPrState("/repo", runnerFor({ gh: { code: 1, stdout: "" } }).run), null);
	assert.equal(await readBitPrState("/repo", runnerFor({}).run), null);
	const noDaily = runnerFor({ gh: { code: 0, stdout: JSON.stringify({ number: 12, title: "x" }) }, daily: { code: 2, stdout: "boom" } });
	assert.equal(await readBitPrState("/repo", noDaily.run), null);
	const notListed = runnerFor({ gh: { code: 0, stdout: JSON.stringify({ number: 12, title: "x" }) }, daily: { code: 0, stdout: JSON.stringify({ pulls: [] }) } });
	assert.equal(await readBitPrState("/repo", notListed.run), null);
});

test("S10: the PR state is cached for 60 s and refreshed on a summary", async () => {
	const clock = fakeClock();
	let calls = 0;
	const run: BitCommandRunner = async (command) => {
		if (command === "gh") calls += 1;
		return command === "gh" ? { code: 0, stdout: JSON.stringify({ number: 1, title: "x" }) } : { code: 0, stdout: JSON.stringify({ pulls: [{ number: 1, title: "x", state: "green", failedChecks: [], reviewState: null }] }) };
	};
	const cache = createBitPrCache({ cwd: "/repo", run, now: clock.now });
	assert.equal(cache.get(), null);
	await cache.refresh();
	await cache.refresh();
	assert.equal(calls, 1);
	assert.equal(cache.get()?.state, "green");
	await clock.advance(60_000);
	await cache.refresh();
	assert.equal(calls, 2);
	await cache.refresh(true);
	assert.equal(calls, 3);
});

test("S10/S16: a failing PR makes Bit failed, a review asking for changes makes it wait", async () => {
	for (const [pull, state] of [[{ state: "failing", failedChecks: ["lint"], reviewState: null }, "failed"], [{ state: "green", failedChecks: [], reviewState: "CHANGES_REQUESTED" }, "waiting"]] as const) {
		const clock = fakeClock();
		const run: BitCommandRunner = async (command) => command === "gh" ? { code: 0, stdout: JSON.stringify({ number: 1, title: "x" }) } : { code: 0, stdout: JSON.stringify({ pulls: [{ number: 1, title: "x", ...pull }] }) };
		const h = engineHarness({ now: clock.now, timers: clock.timers, pr: createBitPrCache({ cwd: "/repo", run, now: clock.now }) });
		h.engine.trigger("manual");
		await clock.advance(0);
		const view = h.engine.view(VIEW);
		assert.equal(view.state, state);
		if (state === "failed") assert.match(view.error ?? "", /lint/);
	}
});
