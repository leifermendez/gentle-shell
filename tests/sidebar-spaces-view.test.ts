import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The sidebar's list (herdr/mods/gentle-spaces, #7 "progress v2"): tabs, the Needs you inbox, and
// each workspace with its threads. The real mod is loaded with fake host modules (as in
// desktop-session-switch.test.ts): `herdr` (spaces, agents, terminals, shared feeds) and
// `gpui-kit` / `gpui-base` (drawing, kept as the strings drawn, ids and tooltips included).

const MODS = new URL("../herdr/mods/", import.meta.url).href;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const delegate = (names: string[]) => `const h = () => globalThis.__modHost;\n${names.map((n) => `export const ${n} = (...a) => h().${n}(...a);`).join("\n")}`;
const FAKES: Record<string, string> = {
	herdr: moduleUrl(delegate(["spaces", "agents", "terminals", "panes", "machines", "focused", "props", "layout", "home", "run", "shared", "setShared", "setAgentOrder", "openOverlay", "theme", "fonts", "settings", "watchFolder", "exec"])),
	"gpui-kit": moduleUrl(`${delegate(["div", "svg", "image"])}\nexport class View {}`),
	"gpui-base": moduleUrl(delegate(["v_flex", "h_flex"])),
};
registerHooks({
	resolve(specifier, context, next) {
		if (FAKES[specifier] && context.parentURL?.startsWith(MODS)) return { url: FAKES[specifier], shortCircuit: true };
		return next(specifier, context);
	},
});

const HOME = "/home/test";
const AGENT = `${HOME}/.gentle-shell/agent`;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60000).toISOString();
const T = (id: string) => `thread-${AGENT}|${id}`;
const LAYOUT = { id: "root", children: [{ id: "sidebar", size: { px: 260 }, children: [{ id: "spaces" }] }, { id: "status", content: { mod: "gentle-status" } }] };

type Feed = Record<string, unknown>;
const feedOf = (id: string, pid: number, cwd: string, over: Feed = {}): Feed => ({
	schema: "gentle-shell.desktop-feed/v1",
	updatedAt: at(6),
	identity: { agentDir: AGENT, sessionId: id, pid, ppid: 1, cwd, sessionName: `session ${id}` },
	activity: { state: "idle" },
	pendingQuestion: null,
	todo: { items: [], progress: { done: 0, total: 0, open: 0 }, current: null, truncated: false },
	...over,
});
const plan = (done: number, total: number, current: string | null = null) => ({ items: [], progress: { done, total, open: total - done }, current, truncated: false });

function makeHost({ spaces, agents, terminals, feeds, focused = null }: { spaces: unknown[]; agents: unknown[]; terminals: unknown[]; feeds: Feed[]; focused?: unknown }) {
	const shared = new Map<string, unknown>([["gentle-shell.feeds", { feeds }], ["gentle-shell.feeds.digest", "d1"]]);
	const drawn: string[] = [];
	const store = new Map<string, string>();
	const draw = (...args: unknown[]) => {
		for (const a of args) if (typeof a === "string") drawn.push(a);
		return element;
	};
	const when = (cond: unknown, fn: (el: unknown) => unknown) => (cond ? fn(element) : element);
	const element: any = new Proxy(function () {}, {
		get: (_t, k) => (k === "then" ? undefined : k === "when" ? when : element),
		apply: (_t, _self, args) => draw(...args),
	});
	const host = {
		drawn,
		order: [] as string[][],
		ran: [] as unknown[][],
		cx: { notify() {}, spawn() {}, timer: { after() { return { cancel() {} }; }, every() { return { cancel() {} }; } } },
	};
	(globalThis as any).__modHost = {
		spaces: () => spaces, agents: () => agents, terminals: () => terminals,
		panes: () => (terminals as Array<{ address: string }>).map((t) => ({ terminal: t.address })),
		machines: () => [], focused: () => focused, props: () => ({}), layout: () => LAYOUT, home: () => HOME,
		run: (...a: unknown[]) => { host.ran.push(a); return null; },
		shared: (k: string) => shared.get(k) ?? null, setShared: (k: string, v: unknown) => { shared.set(k, v); },
		setAgentOrder: (list: string[]) => { host.order.push(list); },
		openOverlay: () => "overlay", theme: () => ({}), fonts: () => [], settings: () => ({}),
		watchFolder: () => new Promise(() => {}), exec: async () => ({ code: 0, stdout: "", stderr: "" }),
		div: draw, svg: draw, image: draw, v_flex: draw, h_flex: draw,
	};
	(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
	return host;
}

async function render(host: ReturnType<typeof makeHost>, setup: (view: any) => void = () => {}) {
	const { default: View } = await import(`${MODS}gentle-spaces/main.js`);
	const view: any = new View();
	view.init({}, host.cx);
	setup(view);
	host.drawn.length = 0;
	view.render();
	return host.drawn;
}

// One window: space "cloud" (two Herdr agents), space "skills" (one Herdr agent), and a TUI session
// in /work/landing, a folder no space holds.
function scene() {
	const spaces = [
		{ id: "s1", name: "cloud", folder: "/work/cloud", active: true, tabs: [] },
		{ id: "s2", name: "skills", folder: "/work/skills", active: false, tabs: [] },
	];
	const agents = [
		{ address: "t1", app: "gentle-shell", status: "working", space: "s1", space_name: "cloud", tab: "tab1", pane: "p1", seq: 1 },
		{ address: "t2", app: "gentle-shell", status: "idle", space: "s1", space_name: "cloud", tab: "tab2", pane: "p2", seq: 2 },
		{ address: "t3", app: "gentle-shell", status: "idle", space: "s2", space_name: "skills", tab: "tab3", pane: "p3", seq: 3 },
		{ address: "t4", app: "gentle-shell", status: "done", space: "s1", space_name: "cloud", tab: "tab4", pane: "p4", seq: 4 },
	];
	const terminals = [{ address: "t1", pid: 101 }, { address: "t2", pid: 102 }, { address: "t3", pid: 103 }, { address: "t4", pid: 104 }];
	const feeds = [
		feedOf("a", 101, "/work/cloud", { activity: { state: "working", phase: "implementing" }, todo: plan(2, 4, "run the tests") }),
		feedOf("b", 102, "/work/cloud", { updatedAt: at(38), activity: { state: "blocked", blockedLabel: "CI red on test:e2e" }, todo: plan(1, 3) }),
		feedOf("c", 103, "/work/skills", { todo: plan(3, 5), bit: { summary: { next: "open PR to main" } } }),
		feedOf("d", 104, "/work/cloud", { todo: plan(4, 4) }),
		feedOf("e", 105, "/work/landing", { pendingQuestion: { kind: "choice", question: "Delete dist/?", toolCallId: "q1", openedAt: at(12) }, todo: plan(4, 5) }),
	];
	return { spaces, agents, terminals, feeds, focused: { space: "s1", tab: "tab1", terminal: "t1", agent: "t1" } };
}

test("S1/S8: the Needs you inbox sits above every workspace, longest stuck first, with its reason, time and action", async () => {
	const drawn = await render(makeHost(scene()));
	const head = drawn.indexOf("NEEDS YOU · 2");
	assert.ok(head >= 0, "inbox eyebrow with its count");
	const blocked = drawn.indexOf("session b", head);
	const waiting = drawn.indexOf("session e", head);
	assert.ok(blocked > head && waiting > blocked, "38 min blocked before 12 min waiting");
	assert.ok(drawn.includes("CI red on test:e2e") && drawn.includes("Delete dist/?"), "each says why");
	assert.ok(drawn.includes("38m") && drawn.includes("12m"));
	assert.ok(drawn.includes("Open") && drawn.includes("Reply"), "blocked opens, waiting replies");
	assert.ok(head < drawn.indexOf("cloud"), "above the workspaces");
});

test("S1: no inbox while nothing waits", async () => {
	const s = scene();
	s.feeds = s.feeds.filter((f) => !["b", "e"].includes((f.identity as { sessionId: string }).sessionId));
	const drawn = await render(makeHost(s));
	assert.ok(!drawn.some((d) => d.startsWith("NEEDS YOU")));
});

test("S3/S4/S2: each thread card sits under its workspace with its state, next step and done / total", async () => {
	const drawn = await render(makeHost(scene()));
	const cloud = drawn.indexOf("space-s1");
	const skills = drawn.indexOf("space-s2");
	const a = drawn.indexOf(T("a"), cloud);
	assert.ok(cloud >= 0 && a > cloud && a < skills, "session a under cloud");
	assert.ok(drawn.indexOf("Next: run the tests", a) > a && drawn.includes("2/4"));
	assert.ok(drawn.includes("mods/gentle-spaces/icons/state-progress.svg") && drawn.includes("mods/gentle-spaces/icons/state-blocked.svg") && drawn.includes("mods/gentle-spaces/icons/state-waiting.svg"));
	const c = drawn.indexOf(T("c"), skills);
	assert.ok(c > skills && drawn.indexOf("Next: open PR to main", c) > c && drawn.includes("3/5"));
});

test("S4: only the shown thread draws its 8 ODD stage dots", async () => {
	const drawn = await render(makeHost(scene()));
	const stages = drawn.filter((d) => d.startsWith("stage-"));
	assert.equal(stages.length, 8);
	assert.ok(stages.every((d) => d.startsWith(`stage-${AGENT}|a-`)));
});

test("S3: a thread with no plan says so instead of a bar", async () => {
	const s = scene();
	(s.feeds[2] as Feed).todo = plan(0, 0);
	(s.feeds[2] as Feed).bit = null;
	const drawn = await render(makeHost(s));
	assert.ok(drawn.includes("No step list"));
	assert.ok(drawn.includes("mods/gentle-spaces/icons/state-noplan.svg"));
});

test("S5: done threads fold into \"N done\"; opening it lists them", async () => {
	const host = makeHost(scene());
	let drawn = await render(host);
	assert.ok(drawn.includes("1 done"));
	assert.ok(!drawn.includes(T("d")), "folded");
	drawn = await render(host, (v) => v.expanded.add("s1"));
	assert.ok(drawn.includes(T("d")));
});

test("S6: tabs filter by state with their counts; each workspace has a dot per open state", async () => {
	const host = makeHost(scene());
	let drawn = await render(host);
	for (const label of ["All", "In progress", "Waiting", "Done"]) assert.ok(drawn.includes(label), label);
	const count = (id: string) => drawn.slice(drawn.indexOf(`tab-count-${id}`)).find((d) => /^\d+$/.test(d));
	assert.deepEqual([count("all"), count("progress"), count("waiting"), count("done")], ["5", "2", "2", "1"], "5 threads: 2 in progress (a, c), 2 waiting (b, e), 1 done (d)");
	assert.ok(drawn.includes("dot-s1-progress") && drawn.includes("dot-s1-blocked") && !drawn.includes("dot-s1-waiting"));
	drawn = await render(host, (v) => { v.filter = "done"; });
	assert.ok(drawn.includes(T("d")));
	assert.ok(!drawn.includes(T("a")) && !drawn.includes(T("c")));
});

test("T11 kept: a session no space holds is its own project group", async () => {
	const drawn = await render(makeHost(scene()));
	const project = drawn.indexOf("project-/work/landing");
	assert.ok(project >= 0 && drawn.indexOf(T("e"), project) > project);
});

test("agent.next / agent.prev keep following the list: Herdr agents in the order shown", async () => {
	const host = makeHost(scene());
	await render(host);
	assert.deepEqual(host.order.at(-1), ["t1", "t2", "t4", "t3"]);
});

test("agent.next / agent.prev follow the rendered order when spaces are grouped by machine", async () => {
	const s = scene();
	(s.spaces[0] as { machine?: string }).machine = "mini";
	const host = makeHost(s);
	const drawn = await render(host);
	assert.ok(drawn.indexOf("space-s2") < drawn.indexOf("space-s1"), "this computer's group first");
	assert.deepEqual(host.order.at(-1), ["t3", "t1", "t2", "t4"]);
});

test("the sidebar's view state lives under its own localStorage keys; an unknown saved filter shows All", async () => {
	const host = makeHost(scene());
	await render(host, (v) => { v.filter = "done"; v.save(); });
	const storage = (globalThis as any).localStorage;
	assert.equal(storage.getItem("gentle-spaces.filter"), JSON.stringify("done"));
	assert.equal(storage.getItem("filter"), null, "no bare key other mods could share");
	storage.setItem("gentle-spaces.filter", JSON.stringify("bogus"));
	const drawn = await render(host);
	assert.ok(drawn.includes(T("a")) && drawn.includes(T("c")), "falls back to All");
});

test("S9: the layout's sidebar drops the separate agents block; the list takes the room", () => {
	const layout = JSON.parse(readFileSync(new URL("../herdr/layouts/gentle-shell.json", import.meta.url), "utf8"));
	const sidebar = layout.root?.children?.find((n: { id: string }) => n.id === "sidebar") ?? layout.children?.find((n: { id: string }) => n.id === "sidebar");
	const ids = sidebar.children.map((n: { id: string }) => n.id);
	assert.deepEqual(ids, ["brand", "spaces", "sidebar-footer"]);
	assert.deepEqual(sidebar.children[1].size, { weight: 1 });
});
