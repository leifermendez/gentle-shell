// Bit (odd/tasks/bit-summary-mascot.md S10): the PR and CI state of the
// session's branch. `bbc daily` (@bbcsoftwarefactory/cli) reports open pulls
// without their head branch, so `gh pr view` names the branch's PR first. Any
// failure is "no PR state"; nothing here ever blocks the session.

import { execFile } from "node:child_process";
import type { BitPrState } from "./bit-summary.ts";

export type BitCommandRunner = (command: string, args: readonly string[], options: { cwd: string; timeoutMs: number }) => Promise<{ code: number | null; stdout: string }>;

/** How long a PR state is reused before it is read again. */
export const BIT_PR_TTL_MS = 60_000;
const GH_TIMEOUT_MS = 10_000;
const DAILY_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 1024 * 1024;
const PR_STATES = new Set(["green", "pending", "failing", "conflicting"]);

export const bitCommandRunner: BitCommandRunner = (command, args, options) => new Promise((resolve) => {
	// npx is a .cmd shim on Windows; the arguments are fixed words and a number.
	const windows = process.platform === "win32";
	execFile(windows && command === "npx" ? "npx.cmd" : command, [...args], {
		cwd: options.cwd,
		encoding: "utf8",
		shell: windows,
		windowsHide: true,
		timeout: options.timeoutMs,
		maxBuffer: MAX_BUFFER,
		env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
	}, (error, stdout) => {
		const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : null) : 0;
		resolve({ code, stdout: typeof stdout === "string" ? stdout : "" });
	});
});

const object = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function json(text: string): unknown {
	try { return JSON.parse(text); } catch { return undefined; }
}

export async function readBitPrState(cwd: string, run: BitCommandRunner): Promise<BitPrState | null> {
	try {
		const view = await run("gh", ["pr", "view", "--json", "number,title"], { cwd, timeoutMs: GH_TIMEOUT_MS });
		const pr = view.code === 0 ? object(json(view.stdout)) : undefined;
		const number = pr?.number;
		if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
		// bbc daily exits non-zero when its audit fails; the report still answers.
		const daily = await run("npx", ["-y", "@bbcsoftwarefactory/cli", "daily", "--number", String(number), "--json", "--no-fetch"], { cwd, timeoutMs: DAILY_TIMEOUT_MS });
		const pulls = object(json(daily.stdout))?.pulls;
		const pull = Array.isArray(pulls) ? pulls.map(object).find((entry) => entry?.number === number) : undefined;
		if (!pull || typeof pull.state !== "string" || !PR_STATES.has(pull.state)) return null;
		const title = typeof pull.title === "string" ? pull.title : typeof pr?.title === "string" ? pr.title : "";
		const failedChecks = Array.isArray(pull.failedChecks) ? pull.failedChecks.filter((name): name is string => typeof name === "string").slice(0, 10) : [];
		return { number, title, state: pull.state as BitPrState["state"], failedChecks, reviewState: typeof pull.reviewState === "string" ? pull.reviewState : null };
	} catch {
		return null;
	}
}

export interface BitPrCache {
	/** The last state read (null before the first answer, or without a PR). */
	get(): BitPrState | null;
	/** Reads again when older than the TTL, or always with `force`; one read at a time. */
	refresh(force?: boolean): Promise<BitPrState | null>;
}

export function createBitPrCache(options: { cwd: string; run: BitCommandRunner; now: () => number; ttlMs?: number }): BitPrCache {
	const ttlMs = options.ttlMs ?? BIT_PR_TTL_MS;
	let state: BitPrState | null = null;
	let readAt = -Infinity;
	let inFlight: Promise<BitPrState | null> | undefined;
	return {
		get: () => state,
		refresh(force = false) {
			if (inFlight) return inFlight;
			if (!force && options.now() - readAt < ttlMs) return Promise.resolve(state);
			readAt = options.now();
			inFlight = readBitPrState(options.cwd, options.run).then((next) => {
				state = next;
				inFlight = undefined;
				return next;
			});
			return inFlight;
		},
	};
}
