// Bit in the chat view (odd/tasks/bit-summary-mascot.md S1, S11, S14-S16): main.js and
// bit-view.js run against recording stubs of the Herdr host modules. Every element method call is
// recorded, so a test can see which ids and texts a render drew. These are stubs, not a real Herdr:
// layout, painting and the pointer are not exercised here.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const MOD = join(dirname(fileURLToPath(import.meta.url)), "..", "herdr", "mods", "gentle-chat");
type Call = [string, unknown[]];
const host = globalThis as unknown as { __chat: { calls: Call[]; writes: [string, string][]; answers: Map<string, unknown> } };
host.__chat = { calls: [], writes: [], answers: new Map() };

// Every name the mod imports from a host module, so the stub exports each one.
const wanted = new Map<string, Set<string>>([["herdr", new Set()], ["gpui-kit", new Set()], ["gpui-base", new Set()]]);
for (const file of readdirSync(MOD).filter((n) => n.endsWith(".js"))) {
	for (const m of readFileSync(join(MOD, file), "utf8").matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
		for (const name of m[1].split(",").map((n) => n.trim()).filter(Boolean)) wanted.get(m[2])?.add(name);
	}
}
// A chainable element: any method returns another one, and each call is recorded; `.when` runs its
// branch, as gpui-kit does, so what a branch draws is recorded too.
const CHAIN = `
const rec = (name, args) => globalThis.__chat.calls.push([name, args]);
const when = (cond, fn) => { rec("when", [Boolean(cond)]); const el = chain(); return cond ? fn(el) : el; };
const chain = () => new Proxy(function () {}, {
  get: (_t, prop) => (typeof prop === "symbol" || prop === "then" ? undefined
    : prop === "when" ? when : (...args) => { rec(prop, args); return chain(); }),
  apply: () => chain(),
});
const ctor = (name) => (...args) => { rec(name, args); return chain(); };
const NS = (name) => new Proxy({}, { get: (_t, prop) => (typeof prop === "symbol" || prop === "then" ? undefined : ctor(name + "." + String(prop))) });
`;
const HERDR: Record<string, string> = {
	agents: "() => []", terminals: "() => []", panes: "() => []", focused: "() => null", props: "() => ({})", layout: "() => null",
	theme: "() => ({})", settings: "() => ({ dark: true })", fonts: "() => []", shared: "() => null", setShared: "() => {}",
	home: "() => \"/home/test\"", run: "() => {}", hc: "async () => ({ code: 0 })", exec: "async () => ({ code: 1 })",
	watchFolder: "() => new Promise(() => {})", nextCommand: "() => new Promise(() => {})", openOverlay: "() => {}",
	writeTextFile: "async (path, text) => { globalThis.__chat.writes.push([path, text]); }",
	// The session's answer to an action: an outbox file named like the inbox file just written.
	readTextFile: `async (path) => {
    const id = path.slice(path.lastIndexOf("/") + 1, -5);
    if (!path.includes("/outbox/") || !globalThis.__chat.answers.has("next")) throw new Error("ENOENT");
    return JSON.stringify({ schema: "gentle-shell.desktop-action-result/v1", id, ...globalThis.__chat.answers.get("next") });
  }`,
};
function stub(module: string): string {
	const lines = [CHAIN];
	for (const name of wanted.get(module) ?? []) {
		if (module === "herdr") lines.push(`export const ${name} = ${HERDR[name] ?? "() => null"};`);
		else if (name === "View") lines.push("export class View {}");
		else if (/^[A-Z]/.test(name)) lines.push(`export const ${name} = NS(${JSON.stringify(name)});`);
		else lines.push(`export const ${name} = ctor(${JSON.stringify(name)});`);
	}
	return `data:text/javascript,${encodeURIComponent(lines.join("\n"))}`;
}
const MODULES = Object.fromEntries([...wanted.keys()].map((m) => [m, stub(m)]));
const FS = `data:text/javascript,${encodeURIComponent(`export * from "node:fs/promises"; export const exists = async (p) => String(p).includes("/inbox/");`)}`;
registerHooks({ resolve(specifier, context, next) {
	if (MODULES[specifier]) return { url: MODULES[specifier], shortCircuit: true };
	if (specifier === "fs/promises" && context.parentURL?.includes("/herdr/mods/")) return { url: FS, shortCircuit: true };
	return next(specifier, context);
} });

const storage = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
	getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
	setItem: (k: string, v: string) => { storage.set(k, String(v)); },
};

const { default: GentleChat } = await import("../herdr/mods/gentle-chat/main.js");

// A host context: timers and tasks are recorded and never run unless a test runs them.
function context() {
	const timers: [number, (cx: unknown) => void][] = [];
	const cx: Record<string, unknown> = {
		notify() {}, stop_propagation() {}, propagate() {}, bind_keys() {}, focus_handle: () => ({ focus() {} }),
		spawn(fn: (cx: unknown) => Promise<void>) { cx.tasks = [...(cx.tasks as unknown[]), fn(cx)]; return { cancel() {} }; },
		sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
		timer: { after: (ms: number, fn: (cx: unknown) => void) => { timers.push([ms, fn]); return { cancel() {} }; }, every: () => ({ cancel() {} }) },
		tasks: [] as Promise<void>[],
		timers,
	};
	return cx;
}

const BIT = {
	state: "green",
	summary: { progress: "4 of 5 todos done, CI green.", task: "#962 · model picker", next: "Review, test, open the PR." },
	updatedAt: Date.now() - 20_000, model: { id: "deepseek/deepseek-v4.1-flash", name: "deepseek-v4.1-flash" }, latencyMs: 380, costUsd: 0.0002,
	error: null, capReached: false, spentTodayUsd: 0.01,
	settings: { model: "auto", dailyCapUsd: 2, refresh: "todos" },
	providers: [
		{ id: "deepseek/deepseek-v4.1-flash", provider: "deepseek", providerName: "DeepSeek", model: "deepseek-v4.1-flash", name: "DeepSeek", costPer1M: 0.07, latencyMs: 380, auto: true },
		{ id: "google/gemini-2.5-flash-lite", provider: "google", providerName: "Google", model: "gemini-2.5-flash-lite", name: "Gemini", costPer1M: 0.1, latencyMs: null, auto: false },
	],
};
const snapshot = (sessionId: string, bit?: Record<string, unknown>) => ({
	schema: "gentle-shell.desktop-feed/v1", updatedAt: `2026-12-10T10:00:0${Math.floor(Math.random() * 10)}Z`,
	identity: { sessionId, sessionName: "Bit test", agentDir: "/agent", cwd: "/repo", pid: 1 },
	...(bit ? { bit } : {}),
});

function chat(sessionId: string, bit?: Record<string, unknown>) {
	const cx = context();
	const v = new GentleChat();
	v.init({}, cx);
	v.key = sessionId;
	v.snap = snapshot(sessionId, bit);
	return { v, cx };
}

// One render: the ids and the plain texts it drew.
function draw(v: { render(cx: unknown): unknown }, cx: unknown) {
	host.__chat.calls = [];
	v.render(cx);
	const ids = host.__chat.calls.filter(([n]) => n === "id").map(([, a]) => String(a[0]));
	const texts = host.__chat.calls.flatMap(([n, a]) => (n === "child" ? [a[0]] : n === "children" && Array.isArray(a[0]) ? a[0] : []))
		.filter((x) => typeof x === "string") as string[];
	return { ids, texts, calls: host.__chat.calls };
}

test("a snapshot without a bit field renders the chat as before: no Bit element, no extra root positioning", () => {
	const { v, cx } = chat("s-none");
	const { ids, calls } = draw(v, cx);
	assert.ok(ids.includes("root") && ids.includes("composer"), "the chat itself still draws");
	assert.deepEqual(ids.filter((id) => id.startsWith("bit")), []);
	assert.ok(!calls.some(([n, a]) => n === "image" && String(a[0]).includes("/bit-")), "no Bit face");
	assert.equal(v.bit.shown(), false);
	assert.equal((cx.timers as [number, unknown][]).filter(([ms]) => ms === 1200 || ms === 30_000).length, 0, "no Bit timer");
});

test("a snapshot with a bit field draws the collapsed avatar with its state dot; a click opens the bubble with the three lines", () => {
	const { v, cx } = chat("s-green", BIT);
	let r = draw(v, cx);
	assert.ok(r.ids.includes("bit-avatar"));
	assert.ok(r.ids.includes("bit-dot"));
	assert.ok(!r.ids.includes("bit-bubble"), "collapsed: only the avatar");
	assert.ok(r.calls.some(([n, a]) => n === "image" && String(a[0]).endsWith("icons/bit-green.svg")));
	v.bit.down({ position: { x: 100, y: 100 } }, cx);
	v.bit.up({ position: { x: 101, y: 101 } }, cx);
	r = draw(v, cx);
	assert.ok(r.ids.includes("bit-bubble"));
	// The labels are drawn uppercase, as the mockup's CSS shows them.
	for (const t of ["Bit", "HOW IT'S GOING", "TASK", "NEXT STEPS", "4 of 5 todos done, CI green.", "#962 · model picker", "Review, test, open the PR.", "summary · 20 s ago", "deepseek-v4.1-flash", "380 ms", "$0.0002"]) {
		assert.ok(r.texts.includes(t), `draws ${JSON.stringify(t)}`);
	}
	// A second click closes it again.
	v.bit.down({ position: { x: 100, y: 100 } }, cx);
	v.bit.up({ position: { x: 100, y: 100 } }, cx);
	assert.ok(!draw(v, cx).ids.includes("bit-bubble"));
});

test("waiting opens the bubble by itself; failed shows the error summary; no summary shows the empty state; the cap says so", () => {
	const { v, cx } = chat("s-wait", { ...BIT, state: "waiting" });
	let r = draw(v, cx);
	assert.ok(r.ids.includes("bit-bubble"), "waiting: bubble open without a click");
	assert.ok(r.calls.some(([n, a]) => n === "image" && String(a[0]).endsWith("icons/bit-waiting.svg")));
	v.snap = snapshot("s-wait", { ...BIT, state: "failed", error: "npm test failed: 3 tests" });
	v.bit.open = true;
	r = draw(v, cx);
	assert.ok(r.texts.includes("npm test failed: 3 tests"));
	assert.ok(r.texts.includes("WHAT FAILED"));
	v.snap = snapshot("s-wait", { ...BIT, state: "green", summary: null, updatedAt: null, capReached: true, spentTodayUsd: 2.01, settings: { ...BIT.settings, dailyCapUsd: 2 } });
	r = draw(v, cx);
	assert.ok(r.texts.includes("No summary yet"));
	assert.ok(r.texts.includes("Daily cap reached ($2.01 of $2.00). Bit stops until tomorrow."));
});

test("working steps a slow bounce with a timer only while working; other states set no timer", () => {
	const { v, cx } = chat("s-work", { ...BIT, state: "working" });
	const timers = cx.timers as [number, unknown][];
	const before = timers.length;
	draw(v, cx);
	assert.equal(timers.slice(before).filter(([ms]) => ms === 1200).length, 1);
	draw(v, cx);
	assert.equal(timers.slice(before).filter(([ms]) => ms === 1200).length, 1, "one stepping timer at a time");
	const green = chat("s-still", BIT);
	const t2 = green.cx.timers as [number, unknown][];
	const n2 = t2.length;
	draw(green.v, green.cx);
	assert.equal(t2.slice(n2).filter(([ms]) => ms === 1200).length, 0);
});

test("working: each step lifts the face, every third step blinks; near the bottom the bubble opens above", () => {
	const { v, cx } = chat("s-steps", { ...BIT, state: "working" });
	const timers = cx.timers as [number, (cx: unknown) => void][];
	const faces = () => draw(v, cx).calls.filter(([n]) => n === "image").map(([, a]) => String(a[0]).replace(/.*icons\//, ""));
	assert.deepEqual(faces(), ["bit-working.svg"]);
	const step = () => { const t = timers.filter(([ms]) => ms === 1200).at(-1)!; timers.splice(timers.indexOf(t), 1); t[1](cx); };
	step();
	let r = draw(v, cx);
	assert.ok(r.calls.some(([n, a]) => n === "mb" && a[0] === 8), "lifted");
	step(); // each render arms the next step
	draw(v, cx);
	step();
	assert.deepEqual(faces(), ["bit-working-blink.svg"]);
	const blink = timers.find(([ms]) => ms === 140)!;
	blink[1](cx);
	assert.deepEqual(faces(), ["bit-working.svg"]);
	v.bit.area = { width: 800, height: 600 };
	v.bit.pos = { left: 24, top: 480 };
	v.bit.open = true;
	r = draw(v, cx);
	assert.ok(r.calls.some(([n, a]) => n === "svg" && String(a[0]).endsWith("bit-tip-down.svg")), "the tip points down at the avatar");
	assert.ok(r.calls.some(([n, a]) => n === "bottom" && a[0] === 600 - 480 + 10));
});

test("a drag beyond a few px moves the avatar, does not toggle, and is remembered per session", () => {
	storage.clear();
	const { v, cx } = chat("s-drag", BIT);
	draw(v, cx);
	v.bit.area = { width: 900, height: 700 };
	v.bit.down({ position: { x: 50, y: 120 } }, cx);
	v.bit.move({ position: { x: 52, y: 121 } }, cx);
	assert.deepEqual(v.bit.position(), { left: 24, top: 90 }, "under the threshold nothing moves");
	v.bit.move({ position: { x: 150, y: 320 } }, cx);
	v.bit.up({ position: { x: 150, y: 320 } }, cx);
	assert.deepEqual(v.bit.position(), { left: 124, top: 290 });
	assert.equal(v.bit.open, false, "a drag is not a click");
	assert.deepEqual(JSON.parse(storage.get("gentle-chat.bit.positions")!)["s-drag"], { left: 124, top: 290 });
	// Clamped to the chat.
	v.bit.down({ position: { x: 0, y: 0 } }, cx);
	v.bit.move({ position: { x: 5000, y: 5000 } }, cx);
	v.bit.up({ position: { x: 5000, y: 5000 } }, cx);
	assert.deepEqual(v.bit.position(), { left: 900 - 76 - 8, top: 700 - 76 - 8 });
	// Another session starts at the default; a new view of the first finds its place again.
	const other = chat("s-other", BIT);
	draw(other.v, other.cx);
	assert.deepEqual(other.v.bit.position(), { left: 24, top: 90 });
	const again = chat("s-drag", BIT);
	draw(again.v, again.cx);
	assert.deepEqual(again.v.bit.position(), { left: 816, top: 616 });
});

test("typing in the daily cap field does not answer the open question with its digits", () => {
	const { v, cx } = chat("s-keys", BIT);
	v.snap = { ...snapshot("s-keys", BIT), pendingQuestion: { toolCallId: "t1", question: "Pick one", options: [{ label: "A" }, { label: "B" }] } };
	draw(v, cx);
	host.__chat.calls = [];
	v.bit.openPanel(cx);
	const focus = host.__chat.calls.find(([n, a]) => n === "on" && a[0] === "focus")?.[1][1] as (e: unknown, cx: unknown) => void;
	assert.equal(typeof focus, "function", "the cap field reports its focus");
	focus({}, cx);
	// main.js's `key` field (the session key) shadows its key() method, so the method is called from the prototype.
	const press = (k: string) => GentleChat.prototype.key.call(v, { key: k, modifiers: {} }, cx);
	press("1");
	assert.equal(v.answered, null);
	const blur = host.__chat.calls.find(([n, a]) => n === "on" && a[0] === "blur")?.[1][1] as (e: unknown, cx: unknown) => void;
	blur({}, cx);
	press("1");
	assert.notEqual(v.answered, null, "with the field blurred the digit answers, as before");
});

test("a quick click released on the avatar before the window handlers exist still toggles once", () => {
	const { v, cx } = chat("s-quick", BIT);
	const r = draw(v, cx);
	const handlers = r.calls.filter(([n, a]) => n === "on_mouse_up" && a[0] === "left");
	assert.ok(handlers.length >= 1, "the avatar listens for its own release");
	v.bit.down({ position: { x: 10, y: 10 } }, cx);
	v.bit.up({ position: { x: 10, y: 10 } }, cx);
	v.bit.up({ position: { x: 10, y: 10 } }, cx); // the window's release of the same click
	assert.equal(v.bit.open, true);
});

test("refresh sends refresh_bit and Save sends set_bit_settings through the session's inbox (S16)", async () => {
	const { v, cx } = chat("s-act", BIT);
	draw(v, cx);
	host.__chat.writes = [];
	host.__chat.answers.set("next", { ok: true, data: {} });
	cx.tasks = []; // main.js's own tasks (its command loop) never end
	v.bit.refresh(cx);
	await Promise.all(cx.tasks as Promise<void>[]);
	assert.equal(host.__chat.writes.length, 1);
	const [path, text] = host.__chat.writes[0];
	assert.match(path, /^\/agent\/desktop\/inbox\/s-act\/[0-9a-f-]+\.json$/);
	const body = JSON.parse(text);
	assert.equal(body.schema, "gentle-shell.desktop-action/v1");
	assert.equal(body.kind, "refresh_bit");
	assert.deepEqual(body.args, {});
	assert.equal(body.sessionId, "s-act");

	v.bit.openPanel(cx);
	let r = draw(v, cx);
	assert.ok(r.ids.includes("bit-panel"));
	for (const t of ["Configure Bit", "Cheapest only", "DeepSeek", "deepseek-v4.1-flash", "$0.07", "380 ms", "Google", "$0.10", "—", "Auto",
		"Only sends the todos, the last reply and the PR state.", "Save", "When todos change"]) {
		assert.ok(r.texts.includes(t), `panel draws ${JSON.stringify(t)}`);
	}
	v.bit.pickModel("google/gemini-2.5-flash-lite", cx);
	v.bit.pickRefresh("todos_and_commands", cx);
	v.bit.setCap("1.5", cx);
	host.__chat.writes = [];
	cx.tasks = [];
	v.bit.save(cx);
	await Promise.all(cx.tasks as Promise<void>[]);
	assert.equal(host.__chat.writes.length, 1);
	const saved = JSON.parse(host.__chat.writes[0][1]);
	assert.equal(saved.kind, "set_bit_settings");
	assert.deepEqual(saved.args, { model: "google/gemini-2.5-flash-lite", dailyCapUsd: 1.5, refresh: "todos_and_commands" });
	assert.equal(v.bit.panel, false, "a saved panel closes");

	// An invalid cap is not sent and says why.
	v.bit.openPanel(cx);
	v.bit.setCap("0", cx);
	host.__chat.writes = [];
	cx.tasks = [];
	v.bit.save(cx);
	await Promise.all(cx.tasks as Promise<void>[]);
	assert.equal(host.__chat.writes.length, 0);
	r = draw(v, cx);
	assert.ok(r.texts.includes("Enter a daily cap above $0 and up to $100."));
});
