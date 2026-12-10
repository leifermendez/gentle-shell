import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createDesktopFeedExtension, type DesktopFeedOptions } from "../extensions/gentle-desktop-feed.ts";
import { DESKTOP_ACTION_SCHEMA, desktopActionInboxDir, desktopActionOutboxDir, parseDesktopAction, runDesktopAction, type DesktopActionOwners } from "../lib/desktop-feed-actions.ts";
import { buildDesktopFeedSnapshot, type DesktopFeedInput, type DesktopFeedSnapshot, type DesktopFeedTimers } from "../lib/desktop-feed.ts";
import { desktopFeedFile } from "../lib/desktop-feed-store.ts";
import { resolveBitSummarySettings } from "../lib/bit-summary-store.ts";
import type { DesktopFeedBit } from "../lib/bit-summary.ts";
import type { BitModelCall } from "../lib/bit-summary-engine.ts";
import type { BitCommandRunner } from "../lib/bit-summary-pr.ts";
import { TODO_DETAILS_KEY, TODO_TOOL_NAME } from "../lib/shell-todo.ts";

// odd/tasks/bit-summary-mascot.md T1 (S16): the `bit` field of the desktop
// snapshot and its two desktop actions.

const NOW = Date.UTC(2026, 11, 10, 10, 0, 0);
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const GENTLE_ENV = { PI_PROGRAM_STATUS_APP: "gentle-shell", HERDR_ENV: "1", HERDR_PANE_ID: "t7" };

const BIT: DesktopFeedBit = {
	state: "working",
	summary: { progress: "1 of 2 done", task: "Bit #1", next: "test, merge" },
	updatedAt: NOW,
	model: { id: "openai/gpt-5-nano", name: "GPT-5 nano" },
	latencyMs: 700,
	costUsd: 0.001,
	error: null,
	capReached: false,
	spentTodayUsd: 0.01,
	settings: { model: "auto", dailyCapUsd: 2, refresh: "todos" },
	providers: [{ id: "openai/gpt-5-nano", provider: "openai", providerName: "OpenAI", model: "gpt-5-nano", name: "GPT-5 nano", costPer1M: 0.45, latencyMs: 700, auto: true }],
};

function input(overrides: Partial<DesktopFeedInput> = {}): DesktopFeedInput {
	return {
		now: NOW,
		identity: { sessionId: "sess-1", sessionFile: undefined, sessionName: undefined, cwd: "/w", realCwd: undefined, pid: 100, ppid: 99, ancestors: [], mode: "tui", agentDir: "/agent", env: {} },
		branch: null,
		model: undefined,
		thinkingLevel: undefined,
		subscription: false,
		profile: { name: undefined, tier: undefined },
		context: undefined,
		usage: undefined,
		permission: undefined,
		todo: { tasks: [], nextId: 1, updatedTurn: null },
		changes: undefined,
		agents: undefined,
		jobs: undefined,
		review: undefined,
		stats: { cost: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, toolCalls: 0, toolErrors: 0, spanMs: 0, cacheHitRate: null, models: [] },
		activity: { working: false, blocked: 0, blockedLabel: undefined, streaming: false, phase: undefined },
		pendingQuestion: undefined,
		...overrides,
	};
}

// ---- Snapshot ----

test("S16: the snapshot carries the bit field in its exact shape", () => {
	assert.deepEqual(buildDesktopFeedSnapshot(input({ bit: BIT })).bit, BIT);
});

test("S16: without Bit the snapshot has no bit field (Bit is hidden)", () => {
	assert.equal(Object.hasOwn(buildDesktopFeedSnapshot(input()), "bit"), false);
});

test("S16: the bit field is bounded like every snapshot text", () => {
	const long = "y".repeat(5000);
	const bit = buildDesktopFeedSnapshot(input({ bit: { ...BIT, summary: { progress: long, task: long, next: long }, error: `bad\u0007${long}`, providers: Array.from({ length: 500 }, () => BIT.providers[0]!) } })).bit!;
	assert.ok(bit.summary!.progress.length <= 500 && bit.error!.length <= 500);
	assert.doesNotMatch(bit.error!, /\u0007/);
	assert.ok(bit.providers.length <= 100);
});

// ---- Actions ----

const action = (kind: string, args: unknown) => JSON.stringify({ schema: DESKTOP_ACTION_SCHEMA, id: "a1", sessionId: "sess-1", kind, args, createdAt: new Date(NOW).toISOString() });

test("S16: refresh_bit takes no arguments", () => {
	assert.equal(parseDesktopAction(action("refresh_bit", {}), "sess-1", NOW).ok, true);
	assert.equal(parseDesktopAction(action("refresh_bit", { force: true }), "sess-1", NOW).ok, false);
});

test("S16: set_bit_settings takes exactly a valid model, cap and refresh", () => {
	const ok = (args: unknown) => parseDesktopAction(action("set_bit_settings", args), "sess-1", NOW).ok;
	assert.equal(ok({ model: "auto", dailyCapUsd: 2, refresh: "todos" }), true);
	assert.equal(ok({ model: "openai/gpt-5-nano", dailyCapUsd: 100, refresh: "todos_and_commands" }), true);
	assert.equal(ok({ model: "anthropic/claude-haiku-4-5", dailyCapUsd: 0.01, refresh: "manual" }), true);
	for (const bad of [
		{ model: "auto", dailyCapUsd: 0, refresh: "todos" },
		{ model: "auto", dailyCapUsd: 101, refresh: "todos" },
		{ model: "auto", dailyCapUsd: "2", refresh: "todos" },
		{ model: "gpt-5-nano", dailyCapUsd: 2, refresh: "todos" },
		{ model: "auto", dailyCapUsd: 2, refresh: "sometimes" },
		{ model: "auto", dailyCapUsd: 2 },
		{ model: "auto", dailyCapUsd: 2, refresh: "todos", extra: 1 },
	]) assert.equal(ok(bad), false, JSON.stringify(bad));
});

function owners(overrides: Partial<DesktopActionOwners> = {}): DesktopActionOwners {
	return {
		setPermissionMode: async () => ({ ok: true, data: {} }),
		cancelJob: async (id) => ({ ok: true, data: { id, cancelled: true } }),
		cancelSubagent: async () => ({ ok: true, data: {} }),
		question: () => undefined,
		working: () => false,
		abortTurn: () => {},
		permissionMode: () => "normal",
		busyAt: () => false,
		...overrides,
	};
}

const parsed = (kind: string, args: unknown) => {
	const result = parseDesktopAction(action(kind, args), "sess-1", NOW);
	if (!result.ok) throw new Error("unparsed");
	return result.action;
};

test("S16: refresh_bit asks Bit for a summary and answers what Bit did", async () => {
	let asked = 0;
	const outcome = await runDesktopAction(parsed("refresh_bit", {}), owners({ refreshBit: () => { asked += 1; return "queued"; } }));
	assert.equal(asked, 1);
	assert.deepEqual(outcome, { ok: true, data: { status: "queued" } });
	assert.equal((await runDesktopAction(parsed("refresh_bit", {}), owners())).ok, false, "a session without Bit refuses it");
});

test("S16: set_bit_settings hands the validated settings to Bit", async () => {
	const saved: unknown[] = [];
	const outcome = await runDesktopAction(parsed("set_bit_settings", { model: "openai/gpt-5-nano", dailyCapUsd: 3, refresh: "manual" }), owners({ setBitSettings: (settings) => { saved.push(settings); } }));
	assert.deepEqual(saved, [{ model: "openai/gpt-5-nano", dailyCapUsd: 3, refresh: "manual" }]);
	assert.deepEqual(outcome, { ok: true, data: { settings: { model: "openai/gpt-5-nano", dailyCapUsd: 3, refresh: "manual" } } });
	const failing = await runDesktopAction(parsed("set_bit_settings", { model: "auto", dailyCapUsd: 3, refresh: "manual" }), owners({ setBitSettings: () => { throw new Error("EACCES"); } }));
	assert.equal(failing.ok, false);
});

test("an existing action kind still behaves as before", async () => {
	const outcome = await runDesktopAction(parsed("cancel_job", { id: "j1" }), owners({ refreshBit: () => "started", setBitSettings: () => {} }));
	assert.deepEqual(outcome, { ok: true, data: { id: "j1", cancelled: true } });
	assert.equal(parseDesktopAction(action("cancel_job", {}), "sess-1", NOW).ok, false);
});

// ---- Extension wiring ----

function fakeClock(start = NOW) {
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
		/** Runs every timer due by `ms` from now. */
		async advance(ms = 0) {
			now += ms;
			for (const [id, timer] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
				if (timer.at > now || !pending.has(id)) continue;
				pending.delete(id);
				timer.fn();
			}
			await settle();
		},
	};
}

type Handler = (event: any, ctx: any) => unknown;

function harness(t: { after(fn: () => void): void }, options: Partial<DesktopFeedOptions> = {}, models: unknown[] = [{ provider: "openai", id: "gpt-5-nano", name: "GPT-5 nano", cost: { input: 0.05, output: 0.4 } }]) {
	const root = mkdtempSync(join(tmpdir(), "desktop-feed-bit-"));
	const agentDir = join(root, "agent");
	const configHome = join(root, "config");
	mkdirSync(configHome, { recursive: true });
	const clock = fakeClock();
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	const handlers = new Map<string, Handler[]>();
	const pi = {
		on(name: string, fn: Handler) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); return () => {}; },
		events: {
			on(name: string, fn: (data: unknown) => void) { const set = listeners.get(name) ?? new Set(); set.add(fn); listeners.set(name, set); return () => { set.delete(fn); }; },
			emit(name: string, data: unknown) { for (const fn of [...(listeners.get(name) ?? [])]) fn(data); },
		},
		registerCommand() {},
		registerTool() {},
		getThinkingLevel: () => "off",
		sendUserMessage() {},
	} as unknown as ExtensionAPI;
	const fire = (name: string, event: unknown, ctx: unknown) => { for (const fn of handlers.get(name) ?? []) fn(event, ctx); };
	const prompts: string[] = [];
	const call: BitModelCall = async (_model, context) => {
		prompts.push(context.prompt);
		return { text: JSON.stringify({ progress: "1 of 1 done", task: "Bit #1", next: "merge" }), costUsd: 0.001 };
	};
	const run: BitCommandRunner = async () => ({ code: 1, stdout: "" });
	let fireWatch: (() => void) | undefined;
	createDesktopFeedExtension({
		env: GENTLE_ENV,
		agentDir,
		now: clock.now,
		timers: clock.timers,
		activityClock: clock.now,
		git: () => async () => ({ stdout: "", code: 128 }),
		parentOf: async () => undefined,
		profile: () => ({ name: undefined, tier: undefined }),
		persona: () => undefined,
		realpath: (path) => path,
		sweep: () => {},
		actionWatch: (_dir, onChange) => { fireWatch = onChange; return () => {}; },
		bit: { configHome, call, run },
		...options,
	})(pi);
	let idle = true;
	const ctx = {
		cwd: root, mode: "tui", hasUI: true,
		isIdle: () => idle,
		abort() {},
		model: { id: "gpt-5.5", provider: "openai", reasoning: false, contextWindow: 200_000 },
		modelRegistry: { isUsingOAuth: () => false, getAvailable: () => models, getProviderDisplayName: (provider: string) => (provider === "openai" ? "OpenAI" : provider), streamSimple: () => { throw new Error("never the real model"); } },
		getContextUsage: () => undefined,
		ui: { setWidget() {}, setStatus() {}, notify() {} },
		sessionManager: {
			getSessionId: () => "sess-1",
			getSessionFile: () => undefined,
			getSessionName: () => undefined,
			getCwd: () => root,
			getBranch: () => [],
			getEntries: () => [],
			getLeafId: () => null,
		},
	};
	const inbox = desktopActionInboxDir(agentDir, "sess-1");
	const outbox = desktopActionOutboxDir(agentDir, "sess-1");
	let n = 0;
	t.after(() => { fire("session_shutdown", {}, ctx); rmSync(root, { recursive: true, force: true }); });
	return {
		fire, ctx, clock, configHome, prompts, root,
		setIdle(value: boolean) { idle = value; },
		start: async () => { fire("session_start", { reason: "startup" }, ctx); await clock.advance(); await clock.advance(1000); },
		snapshot: () => JSON.parse(readFileSync(desktopFeedFile(agentDir, "sess-1"), "utf8")) as DesktopFeedSnapshot,
		async act(kind: string, args: Record<string, unknown>) {
			n += 1;
			const id = `a${n}`;
			writeFileSync(join(inbox, `${id}.json`), JSON.stringify({ schema: DESKTOP_ACTION_SCHEMA, id, sessionId: "sess-1", kind, args, createdAt: new Date(clock.now() - 1000).toISOString() }));
			fireWatch?.();
			await settle();
			await clock.advance(1000);
			const file = join(outbox, `${id}.json`);
			return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } : undefined;
		},
	};
}

test("S16: a live session publishes Bit with its connected providers and settings", async (t) => {
	const h = harness(t);
	await h.start();
	const bit = h.snapshot().bit!;
	assert.equal(bit.state, "green");
	assert.equal(bit.summary, null);
	assert.deepEqual(bit.settings, { model: "auto", dailyCapUsd: 2, refresh: "todos" });
	assert.deepEqual(bit.providers, [{ id: "openai/gpt-5-nano", provider: "openai", providerName: "OpenAI", model: "gpt-5-nano", name: "GPT-5 nano", costPer1M: 0.45, latencyMs: null, auto: true }]);
});

test("S16: a session whose registry lists no models has no Bit", async (t) => {
	const h = harness(t, {}, undefined as never);
	(h.ctx.modelRegistry as Record<string, unknown>).getAvailable = undefined;
	await h.start();
	assert.equal(Object.hasOwn(h.snapshot(), "bit"), false);
});

test("S9/S16: a todo change asks Bit for a summary and the snapshot shows it", async (t) => {
	const h = harness(t);
	await h.start();
	const tasks = [{ id: 1, title: "Build Bit", status: "done" }];
	h.fire("tool_execution_end", { toolName: TODO_TOOL_NAME, toolCallId: "c1", isError: false, result: { details: { [TODO_DETAILS_KEY]: { tasks, nextId: 2, updatedTurn: 1 } } } }, h.ctx);
	await h.clock.advance();
	await h.clock.advance(1000);
	assert.equal(h.prompts.length, 1);
	assert.deepEqual(JSON.parse(h.prompts[0]!).todos.items, [{ title: "Build Bit", state: "done" }]);
	const bit = h.snapshot().bit!;
	assert.deepEqual(bit.summary, { progress: "1 of 1 done", task: "Bit #1", next: "merge" });
	assert.deepEqual(bit.model, { id: "openai/gpt-5-nano", name: "GPT-5 nano" });
	assert.equal(bit.costUsd, 0.001);
});

test("S3: the last assistant reply is what Bit reads", async (t) => {
	const h = harness(t);
	await h.start();
	h.fire("message_end", { message: { role: "assistant", content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: "Tests pass now." }] } }, h.ctx);
	await h.act("refresh_bit", {});
	assert.equal(JSON.parse(h.prompts[0]!).lastReply, "Tests pass now.");
	assert.doesNotMatch(h.prompts[0]!, /hidden/);
});

test("S14/S16: a failed bash command makes Bit failed with a short error line, and a later success clears it", async (t) => {
	const h = harness(t);
	await h.start();
	h.fire("tool_execution_start", { toolName: "bash", toolCallId: "b1", args: { command: "npm test" } }, h.ctx);
	h.fire("tool_execution_end", { toolName: "bash", toolCallId: "b1", isError: true, result: { content: [{ type: "text", text: "exit 1" }] } }, h.ctx);
	await h.clock.advance(1000);
	assert.equal(h.snapshot().bit!.state, "failed");
	assert.equal(h.snapshot().bit!.error, "Command failed: npm test");
	h.fire("tool_execution_start", { toolName: "bash", toolCallId: "b2", args: { command: "npm test" } }, h.ctx);
	h.fire("tool_execution_end", { toolName: "bash", toolCallId: "b2", isError: false, result: {} }, h.ctx);
	await h.clock.advance(1000);
	assert.equal(h.snapshot().bit!.state, "green");
});

test("S16: an open question makes Bit wait", async (t) => {
	const h = harness(t);
	await h.start();
	h.fire("ui_prompt_start", { title: "Allow?", kind: "confirm" }, h.ctx);
	await h.clock.advance(1000);
	assert.equal(h.snapshot().bit!.state, "waiting");
});

test("S16: set_bit_settings writes the settings file and the snapshot follows", async (t) => {
	const h = harness(t);
	await h.start();
	const answer = await h.act("set_bit_settings", { model: "openai/gpt-5-nano", dailyCapUsd: 4, refresh: "manual" });
	assert.equal(answer?.ok, true);
	assert.deepEqual(resolveBitSummarySettings({ configHome: h.configHome }).settings, { model: "openai/gpt-5-nano", dailyCapUsd: 4, refresh: "manual" });
	assert.deepEqual(h.snapshot().bit!.settings, { model: "openai/gpt-5-nano", dailyCapUsd: 4, refresh: "manual" });
});

test("S16: refresh_bit runs on demand and the answer names what Bit did", async (t) => {
	const h = harness(t);
	await h.start();
	const first = await h.act("refresh_bit", {});
	assert.deepEqual(first?.data, { status: "started" });
	assert.equal(h.prompts.length, 1);
	const second = await h.act("refresh_bit", {});
	assert.deepEqual(second?.data, { status: "queued" });
	assert.equal(h.prompts.length, 1, "the 30 s throttle still applies");
});
