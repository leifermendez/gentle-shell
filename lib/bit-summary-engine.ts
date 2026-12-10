// Bit (odd/tasks/bit-summary-mascot.md S3, S8, S9, S14, S16): when the mascot
// asks a model for its three lines. A trigger runs one out-of-band call at
// most every 30 s (triggers inside the window coalesce into one call when it
// opens), never while the session has been idle for 15 min, and never once
// today's spend reached the daily cap. The desktop feed owns the engine and
// publishes its `view` in the snapshot.

import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import type { DesktopFeedTimers } from "./desktop-feed.ts";
import type { TodoState } from "./shell-todo.ts";
import { localDayKey } from "./stats-collector.ts";
import {
	BIT_SYSTEM_PROMPT,
	bitProviders,
	bitState,
	bitSummaryPrompt,
	parseBitSummary,
	resolveBitModel,
	type BitModelInput,
	type BitProvider,
	type BitSummaryText,
	type DesktopFeedBit,
} from "./bit-summary.ts";
import { readBitSummaryUsage, recordBitSummaryUsage, resolveBitSummarySettings, writeBitSummarySettings, type BitSummarySettings, type BitSummaryUsage } from "./bit-summary-store.ts";
import type { BitPrCache } from "./bit-summary-pr.ts";

export const BIT_THROTTLE_MS = 30_000;
export const BIT_IDLE_MS = 15 * 60_000;
export const BIT_CALL_TIMEOUT_MS = 20_000;
/** S3: about 900 tokens per summary, its bounded input included. */
export const BIT_MAX_TOKENS = 300;

export type BitTrigger = "todos" | "command" | "manual";
/** What a trigger did: `queued` runs when the throttle window (or the call in flight) ends. */
export type BitTriggerStatus = "started" | "queued" | "off" | "idle" | "cap" | "closed";
export type BitModelCall = (model: BitProvider, context: { systemPrompt: string; prompt: string }, signal: AbortSignal) => Promise<{ text: string; costUsd: number }>;

export interface BitEngineOptions {
	now: () => number;
	timers: DesktopFeedTimers;
	/** Where the settings and usage files live; defaults to the Gentle AI config home. */
	configHome?: string;
	models: () => readonly BitModelInput[];
	providerName?: (provider: string) => string | undefined;
	call: BitModelCall;
	/** What the session shows now; the PR state is added here. */
	input: () => { todo: TodoState; lastReply: string | undefined };
	pr?: BitPrCache;
	/** True while the agent, a job or a subagent works: a busy session is never idle. */
	busy?: () => boolean;
	/** Bit changed: schedule a snapshot write. */
	onChange: () => void;
}

/** What the feed knows: an open question or permission, the last command's failure, live work. */
export interface BitViewSignals {
	waiting: boolean;
	failed: boolean;
	working: boolean;
	error: string | null;
}

export interface BitEngine {
	trigger(reason: BitTrigger): BitTriggerStatus;
	/** The session did something: Bit wakes and the idle clock restarts. */
	activity(): void;
	view(signals: BitViewSignals): DesktopFeedBit;
	/** Writes the settings store (throws when it cannot) and applies them. */
	saveSettings(settings: BitSummarySettings): void;
	close(): void;
}

const ERROR_TEXT = 120;
const firstLine = (value: unknown) => String(value ?? "").split("\n", 1)[0]!.slice(0, ERROR_TEXT);

export function createBitSummaryEngine(options: BitEngineOptions): BitEngine {
	const store = { configHome: options.configHome };
	let settings = resolveBitSummarySettings(store).settings;
	let usage: BitSummaryUsage = readBitSummaryUsage(options.now(), store);
	let lastActivity = options.now();
	let idleTimer: unknown;
	let throttle: unknown;
	let pending = false;
	let inFlight: AbortController | undefined;
	let lastCallAt = -Infinity;
	let summary: BitSummaryText | null = null;
	let updatedAt: number | null = null;
	let model: DesktopFeedBit["model"] = null;
	let latencyMs: number | null = null;
	let costUsd: number | null = null;
	let error: string | null = null;
	let closed = false;

	const changed = () => {
		if (closed) return;
		try { options.onChange(); } catch { /* the feed decides when to write */ }
	};
	const busy = () => { try { return options.busy?.() === true; } catch { return false; } };
	const idle = () => !busy() && options.now() - lastActivity >= BIT_IDLE_MS;
	const armIdle = () => {
		if (idleTimer !== undefined) options.timers.clear(idleTimer);
		idleTimer = options.timers.set(() => { idleTimer = undefined; changed(); }, BIT_IDLE_MS);
	};
	const spent = () => (usage.day === localDayKey(options.now()) ? usage.spentUsd : 0);
	const capReached = () => spent() >= settings.dailyCapUsd;
	// Other sessions share both files: read them again before deciding to call.
	const reload = () => {
		try { settings = resolveBitSummarySettings(store).settings; } catch { /* keep the last */ }
		try { usage = readBitSummaryUsage(options.now(), store); } catch { /* keep the last */ }
	};
	const providers = () => {
		let models: readonly BitModelInput[] = [];
		try { models = options.models() ?? []; } catch { models = []; }
		return bitProviders(models, (id) => usage.latency[id] ?? null, options.providerName);
	};
	const enabled = (reason: BitTrigger) => reason === "manual"
		|| (reason === "todos" ? settings.refresh !== "manual" : settings.refresh === "todos_and_commands");

	const run = async (choice: BitProvider) => {
		const controller = new AbortController();
		inFlight = controller;
		lastCallAt = options.now();
		let timeout: unknown;
		try {
			const pr = options.pr ? await options.pr.refresh(true) : null;
			if (closed) return;
			const prompt = bitSummaryPrompt({ ...options.input(), pr });
			timeout = options.timers.set(() => controller.abort(), BIT_CALL_TIMEOUT_MS);
			const started = options.now();
			const result = await options.call(choice, { systemPrompt: BIT_SYSTEM_PROMPT, prompt }, controller.signal);
			if (closed) return;
			const elapsed = Math.max(0, options.now() - started);
			const cost = typeof result?.costUsd === "number" && Number.isFinite(result.costUsd) && result.costUsd > 0 ? result.costUsd : 0;
			try { usage = recordBitSummaryUsage({ modelId: choice.id, costUsd: cost, latencyMs: elapsed }, options.now(), store); }
			catch { usage = { ...usage, spentUsd: spent() + cost, day: localDayKey(options.now()) }; }
			model = { id: choice.id, name: choice.name };
			latencyMs = elapsed;
			costUsd = cost;
			const parsed = parseBitSummary(result?.text ?? "");
			if (parsed) {
				summary = parsed;
				updatedAt = options.now();
				error = null;
			} else error = "Bit could not read the summary";
		} catch (failure) {
			error = controller.signal.aborted ? "The summary call timed out" : `The summary call failed: ${firstLine(failure instanceof Error ? failure.message : failure)}`;
		} finally {
			if (timeout !== undefined) options.timers.clear(timeout);
			if (inFlight === controller) inFlight = undefined;
		}
		changed();
		pump();
	};

	/** Starts the pending call when the window is open; true when it started. */
	const pump = (): boolean => {
		if (!pending || inFlight || closed) return false;
		const wait = lastCallAt + BIT_THROTTLE_MS - options.now();
		if (wait > 0) {
			if (throttle === undefined) throttle = options.timers.set(() => { throttle = undefined; reload(); pump(); }, wait);
			return false;
		}
		pending = false;
		if (idle()) return false;
		if (capReached()) { changed(); return false; }
		const choice = resolveBitModel(settings.model, providers());
		if (!choice) {
			error = "No connected model for Bit";
			changed();
			return false;
		}
		void run(choice);
		return true;
	};

	armIdle();
	return {
		trigger(reason) {
			if (closed) return "closed";
			reload();
			if (!enabled(reason)) return "off";
			if (idle()) return "idle";
			if (capReached()) { changed(); return "cap"; }
			pending = true;
			return pump() ? "started" : "queued";
		},
		activity() {
			if (closed) return;
			const wasIdle = idle();
			lastActivity = options.now();
			armIdle();
			if (wasIdle) changed();
		},
		view(signals) {
			const pr = options.pr?.get() ?? null;
			// A stale PR state is read again in the background; its answer schedules a write.
			if (options.pr && !closed && !idle()) void options.pr.refresh().then((next) => { if (next !== pr) changed(); }, () => undefined);
			const prFailing = pr?.state === "failing";
			const state = bitState({ waiting: signals.waiting || pr?.reviewState === "CHANGES_REQUESTED", failed: signals.failed || prFailing, working: signals.working, idle: idle() });
			const prError = prFailing ? `CI failing${pr!.failedChecks.length > 0 ? `: ${pr!.failedChecks.slice(0, 3).join(", ")}` : ""}` : null;
			const failure = signals.failed ? signals.error : prError;
			return {
				state,
				summary,
				updatedAt,
				model,
				latencyMs,
				costUsd,
				error: (state === "failed" && failure) || error,
				capReached: capReached(),
				spentTodayUsd: spent(),
				settings: { ...settings },
				providers: providers(),
			};
		},
		saveSettings(next) {
			writeBitSummarySettings(next, store);
			settings = { model: next.model, dailyCapUsd: next.dailyCapUsd, refresh: next.refresh };
			changed();
		},
		close() {
			if (closed) return;
			closed = true;
			pending = false;
			for (const handle of [idleTimer, throttle]) if (handle !== undefined) options.timers.clear(handle);
			idleTimer = undefined;
			throttle = undefined;
			inFlight?.abort();
		},
	};
}

/** The out-of-band call through pi's registry (its own auth), as the auto-permission classifier makes it. */
export function bitRegistryCall(registry: () => Pick<ModelRegistry, "getAvailable" | "streamSimple">, now: () => number = Date.now): BitModelCall {
	return async (choice, context, signal) => {
		const target = registry();
		const model = target.getAvailable().find((entry) => entry.provider === choice.provider && entry.id === choice.model);
		if (!model) throw new Error(`${choice.id} is no longer connected`);
		const request: Context = { systemPrompt: context.systemPrompt, messages: [{ role: "user", content: context.prompt, timestamp: now() }] };
		const message: AssistantMessage = await target.streamSimple(model, request, { maxTokens: BIT_MAX_TOKENS, reasoning: "minimal", maxRetries: 0, signal }).result();
		if (message.stopReason === "error" || message.stopReason === "aborted") throw new Error(message.errorMessage || message.stopReason);
		const text = message.content.filter((part) => part.type === "text").map((part) => (part as { text: string }).text).join("");
		const cost = message.usage?.cost?.total;
		return { text, costUsd: typeof cost === "number" && Number.isFinite(cost) ? cost : 0 };
	};
}
