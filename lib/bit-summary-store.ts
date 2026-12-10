// Bit (odd/tasks/bit-summary-mascot.md S8, S16): its settings and its usage,
// both global across sessions under the Gentle AI config home. The settings
// follow the Herdr task summary store (lib/herdr-task-summary-policy.ts): a
// bounded read, strict validation, and an atomic 0600 replacement.

import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gentlePiConfigHome } from "./agent-home.ts";
import { localDayKey } from "./stats-collector.ts";

export const BIT_SUMMARY_SCHEMA = "gentle-pi.bit-summary/v1";
export const BIT_SUMMARY_USAGE_SCHEMA = "gentle-pi.bit-summary-usage/v1";
export const BIT_REFRESH_MODES = ["todos", "todos_and_commands", "manual"] as const;
export type BitRefreshMode = (typeof BIT_REFRESH_MODES)[number];
export const BIT_MAX_DAILY_CAP_USD = 100;
/** Calls averaged into a model's latency, and models remembered. */
export const BIT_LATENCY_SAMPLES = 5;
const BIT_LATENCY_MODELS = 50;
const SETTINGS_BYTES = 4096;
const USAGE_BYTES = 64 * 1024;

export interface BitSummarySettings {
	/** "auto" or a connected model as "provider/modelId". */
	model: string;
	dailyCapUsd: number;
	refresh: BitRefreshMode;
}
export const DEFAULT_BIT_SUMMARY_SETTINGS: BitSummarySettings = { model: "auto", dailyCapUsd: 2, refresh: "todos" };
export interface BitSummaryStoreOptions { configHome?: string }

export interface BitSummaryResolution {
	settings: BitSummarySettings;
	malformed: boolean;
	readError: boolean;
	file: string;
	source: "global_file" | "default";
}

/** The model id is everything after the first slash (OpenRouter ids have their own). */
const MODEL_REF = /^[^/\s\u0000-\u001f\u007f]+\/[^\s\u0000-\u001f\u007f]+$/;

export function isBitModelChoice(value: unknown): value is string {
	return value === "auto" || (typeof value === "string" && value.length <= 256 && MODEL_REF.test(value));
}

export function isBitDailyCap(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= BIT_MAX_DAILY_CAP_USD;
}

export function isBitSummarySettings(value: unknown): value is BitSummarySettings {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const settings = value as Record<string, unknown>;
	return Object.keys(settings).length === 3 && Object.hasOwn(settings, "model") && Object.hasOwn(settings, "dailyCapUsd") && Object.hasOwn(settings, "refresh")
		&& isBitModelChoice(settings.model) && isBitDailyCap(settings.dailyCapUsd)
		&& BIT_REFRESH_MODES.includes(settings.refresh as BitRefreshMode);
}

const storeFile = (options: BitSummaryStoreOptions, name: string) => join(resolve(options.configHome ?? gentlePiConfigHome()), name);

/** The file's text, or `missing`; directories, FIFOs and oversized files are read errors. */
function readBounded(file: string, max: number): { text: string } | { missing: true } {
	let fd: number | undefined;
	try {
		fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > max) throw new Error("Unsupported Bit store file");
		const buffer = Buffer.alloc(max + 1);
		const length = readSync(fd, buffer, 0, buffer.length, 0);
		if (length > max) throw new Error("Oversized Bit store file");
		return { text: buffer.toString("utf8", 0, length) };
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { missing: true };
		throw error;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

function writeAtomic(file: string, body: unknown): void {
	const temporary = `${file}.${randomUUID()}.tmp`;
	mkdirSync(resolve(file, ".."), { recursive: true });
	try {
		writeFileSync(temporary, `${JSON.stringify(body)}\n`, { flag: "wx", mode: 0o600 });
		renameSync(temporary, file);
	} catch (error) {
		try { rmSync(temporary, { force: true }); } catch { /* keep the original error */ }
		throw error;
	}
}

const object = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function resolveBitSummarySettings(options: BitSummaryStoreOptions = {}): BitSummaryResolution {
	const file = storeFile(options, "bit-summary.json");
	const fallback = { settings: { ...DEFAULT_BIT_SUMMARY_SETTINGS }, file };
	let read: ReturnType<typeof readBounded>;
	try { read = readBounded(file, SETTINGS_BYTES); } catch { return { ...fallback, malformed: false, readError: true, source: "global_file" }; }
	if ("missing" in read) return { ...fallback, malformed: false, readError: false, source: "default" };
	let settings: BitSummarySettings | undefined;
	try {
		const { schema, ...candidate } = object(JSON.parse(read.text)) ?? {};
		if (schema === BIT_SUMMARY_SCHEMA && isBitSummarySettings(candidate)) settings = candidate;
	} catch { /* Invalid JSON is malformed, not a read failure. */ }
	return { ...fallback, settings: settings ?? fallback.settings, malformed: !settings, readError: false, source: "global_file" };
}

/** Validate both the new value and the existing store before atomic replacement. */
export function writeBitSummarySettings(settings: BitSummarySettings, options: BitSummaryStoreOptions = {}): string {
	if (!isBitSummarySettings(settings)) throw new TypeError("Invalid Bit settings");
	const current = resolveBitSummarySettings(options);
	if (current.malformed || current.readError) throw new Error("Refusing to overwrite unreadable or malformed Bit settings");
	writeAtomic(current.file, { schema: BIT_SUMMARY_SCHEMA, model: settings.model, dailyCapUsd: settings.dailyCapUsd, refresh: settings.refresh });
	return current.file;
}

// ---- Usage ----

export interface BitSummaryUsage {
	/** The local day `spentUsd` counts. */
	day: string;
	spentUsd: number;
	/** Average latency of the last calls, per "provider/modelId". */
	latency: Record<string, number>;
}

interface UsageFile { day: string; spentUsd: number; samples: Record<string, number[]> }

const sampleList = (value: unknown): number[] => (Array.isArray(value) ? value.filter((ms) => typeof ms === "number" && Number.isFinite(ms) && ms >= 0).slice(-BIT_LATENCY_SAMPLES) : []);

function readUsageFile(options: BitSummaryStoreOptions): UsageFile {
	const empty: UsageFile = { day: "", spentUsd: 0, samples: {} };
	try {
		const read = readBounded(storeFile(options, "bit-summary-usage.json"), USAGE_BYTES);
		if ("missing" in read) return empty;
		const data = object(JSON.parse(read.text));
		if (!data || data.schema !== BIT_SUMMARY_USAGE_SCHEMA) return empty;
		const samples: Record<string, number[]> = {};
		for (const [id, list] of Object.entries(object(data.samples) ?? {}).slice(0, BIT_LATENCY_MODELS)) {
			const kept = sampleList(list);
			if (kept.length > 0) samples[id] = kept;
		}
		const spent = typeof data.spentUsd === "number" && Number.isFinite(data.spentUsd) && data.spentUsd >= 0 ? data.spentUsd : 0;
		return { day: typeof data.day === "string" ? data.day : "", spentUsd: spent, samples };
	} catch { return empty; }
}

const average = (list: readonly number[]) => Math.round(list.reduce((sum, ms) => sum + ms, 0) / list.length);
const usd = (value: number) => Math.round(value * 1e9) / 1e9;

function usageView(file: UsageFile, today: string): BitSummaryUsage {
	const latency: Record<string, number> = {};
	for (const [id, list] of Object.entries(file.samples)) latency[id] = average(list);
	return { day: today, spentUsd: file.day === today ? usd(file.spentUsd) : 0, latency };
}

export function readBitSummaryUsage(now: number, options: BitSummaryStoreOptions = {}): BitSummaryUsage {
	return usageView(readUsageFile(options), localDayKey(now));
}

/**
 * Adds one call's cost and latency. Sessions share the file: two writes racing
 * may drop one call's cost (a slight undercount of the day's spend).
 */
export function recordBitSummaryUsage(sample: { modelId: string; costUsd: number; latencyMs: number }, now: number, options: BitSummaryStoreOptions = {}): BitSummaryUsage {
	const today = localDayKey(now);
	const file = readUsageFile(options);
	const cost = Number.isFinite(sample.costUsd) && sample.costUsd > 0 ? sample.costUsd : 0;
	const spentUsd = (file.day === today ? file.spentUsd : 0) + cost;
	const { [sample.modelId]: previous = [], ...others } = file.samples;
	const samples: Record<string, number[]> = { ...others, [sample.modelId]: sampleList([...previous, Math.max(0, Math.round(sample.latencyMs))]) };
	const ids = Object.keys(samples);
	for (const id of ids.slice(0, Math.max(0, ids.length - BIT_LATENCY_MODELS))) delete samples[id];
	const next: UsageFile = { day: today, spentUsd, samples };
	writeAtomic(storeFile(options, "bit-summary-usage.json"), { schema: BIT_SUMMARY_USAGE_SCHEMA, ...next });
	return usageView(next, today);
}
