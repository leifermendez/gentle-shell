// Bit (odd/tasks/bit-summary-mascot.md S3-S7, S12, S14, S16): the pure half of
// the mascot's three-line summary. It shapes what Bit publishes in the desktop
// snapshot, picks the model, decides the state, and builds and reads the one
// out-of-band call. No I/O and no timers here (lib/bit-summary-engine.ts).

import { todoSummary, type TodoState } from "./shell-todo.ts";
import type { BitSummarySettings } from "./bit-summary-store.ts";

export const BIT_STATES = ["green", "working", "waiting", "failed", "idle"] as const;
export type BitState = (typeof BIT_STATES)[number];

export interface BitSummaryText {
	progress: string;
	task: string;
	next: string;
}

export interface BitProvider {
	id: string;
	provider: string;
	providerName: string;
	model: string;
	name: string;
	/** USD per 1M tokens: input + output. */
	costPer1M: number;
	latencyMs: number | null;
	/** The current Auto pick. */
	auto: boolean;
}

/** The snapshot's `bit` field (S16): both the extension and the Herdr mod read this exact shape. */
export interface DesktopFeedBit {
	state: BitState;
	summary: BitSummaryText | null;
	/** ms epoch of the summary. */
	updatedAt: number | null;
	model: { id: string; name: string } | null;
	latencyMs: number | null;
	/** USD of the last summary. */
	costUsd: number | null;
	error: string | null;
	capReached: boolean;
	spentTodayUsd: number;
	settings: BitSummarySettings;
	providers: BitProvider[];
}

/** A connected model as pi's registry lists it (`ctx.modelRegistry.getAvailable()`). */
export interface BitModelInput {
	provider: string;
	id: string;
	name?: string;
	cost?: { input?: number; output?: number };
}

const price = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** Lowest price, then the lower measured latency (unknown after known), then registry order. */
function autoIndex(list: readonly BitProvider[]): number {
	let best = -1;
	list.forEach((entry, index) => {
		const pick = list[best];
		if (!pick || entry.costPer1M < pick.costPer1M) { best = index; return; }
		if (entry.costPer1M > pick.costPer1M || entry.latencyMs === null) return;
		if (pick.latencyMs === null || entry.latencyMs < pick.latencyMs) best = index;
	});
	return best;
}

export function bitProviders(models: readonly BitModelInput[], latencyOf: (id: string) => number | null, providerName?: (provider: string) => string | undefined): BitProvider[] {
	const list: BitProvider[] = [];
	for (const model of models) {
		if (typeof model?.provider !== "string" || typeof model.id !== "string" || !model.provider || !model.id) continue;
		const id = `${model.provider}/${model.id}`;
		let display: string | undefined;
		try { display = providerName?.(model.provider); } catch { display = undefined; }
		list.push({
			id,
			provider: model.provider,
			providerName: display || model.provider,
			model: model.id,
			name: typeof model.name === "string" && model.name ? model.name : model.id,
			// Rounded so float noise never breaks a price tie.
			costPer1M: Math.round((price(model.cost?.input) + price(model.cost?.output)) * 1e6) / 1e6,
			latencyMs: latencyOf(id),
			auto: false,
		});
	}
	const auto = autoIndex(list);
	if (auto >= 0) list[auto]!.auto = true;
	return list;
}

/** The configured model when it is connected, else the Auto pick. */
export function resolveBitModel(choice: string, providers: readonly BitProvider[]): BitProvider | undefined {
	return (choice !== "auto" ? providers.find((entry) => entry.id === choice) : undefined) ?? providers.find((entry) => entry.auto);
}

export function bitState(signals: { waiting: boolean; failed: boolean; working: boolean; idle: boolean }): BitState {
	if (signals.waiting) return "waiting";
	if (signals.failed) return "failed";
	if (signals.working) return "working";
	return signals.idle ? "idle" : "green";
}

// ---- The model call ----

/** The PR of the session's branch, as `bbc daily` reports it (S10). */
export interface BitPrState {
	number: number;
	title: string;
	state: "green" | "pending" | "failing" | "conflicting";
	failedChecks: string[];
	reviewState: string | null;
}

export interface BitSummaryInput {
	todo: TodoState;
	lastReply: string | undefined;
	pr: BitPrState | null;
}

export const BIT_INPUT_LIMITS = { todos: 30, todoTitle: 120, reply: 1500, field: 160 } as const;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const BIT_SYSTEM_PROMPT = [
	"You are Bit, a small mascot assistant that sits next to a coding chat.",
	"Your owner is very distracted and needs to know what is going on at a glance, so you are terse.",
	"You receive JSON with the session's todo list and its progress, the agent's last reply, and the state of the pull request and its CI checks (null when there is none). That is all you know; never invent more.",
	"Answer with exactly one JSON object and nothing else: {\"progress\": \"...\", \"task\": \"...\", \"next\": \"...\"}",
	"- progress: how it is going, in one short sentence: todo progress, CI and PR state.",
	"- task: the issue, PR or feature being worked on, by its short name.",
	"- next: what is left, at most three verbs.",
	"Each value under 80 characters. No markdown.",
	"Write in the language of the agent's last reply (the conversation's language); without a reply, in the language of the todos.",
].join("\n");

/** The user message: only the todos, the last reply and the PR state (S3), bounded. */
export function bitSummaryPrompt(input: BitSummaryInput): string {
	const tasks = input.todo.tasks ?? [];
	return JSON.stringify({
		todos: {
			items: tasks.slice(0, BIT_INPUT_LIMITS.todos).map((task) => ({ title: clip(String(task.title ?? ""), BIT_INPUT_LIMITS.todoTitle), state: task.status })),
			progress: todoSummary(input.todo),
		},
		lastReply: input.lastReply ? clip(input.lastReply, BIT_INPUT_LIMITS.reply) : null,
		pr: input.pr ? { number: input.pr.number, title: clip(input.pr.title, BIT_INPUT_LIMITS.todoTitle), state: input.pr.state, failedChecks: input.pr.failedChecks.slice(0, 5), reviewState: input.pr.reviewState } : null,
	});
}

/** The three fields of the first JSON object in the reply; undefined when it has no such object. */
export function parseBitSummary(text: string): BitSummaryText | undefined {
	if (typeof text !== "string") return undefined;
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	let value: unknown;
	try { value = JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const { progress, task, next } = value as Record<string, unknown>;
	if (typeof progress !== "string" || typeof task !== "string" || typeof next !== "string") return undefined;
	const field = (line: string) => clip(line.replace(/[\u0000-\u001f\u007f]+/g, " ").trim(), BIT_INPUT_LIMITS.field);
	return { progress: field(progress), task: field(task), next: field(next) };
}
