// LAYER: Interface
// Contains: the sidebar list: tabs, the Needs you inbox, each workspace and its thread cards
// Rules: draws threads.js cards; reads Herdr and the shared feeds, no read or watch of its own.
// BigO: O(n^2) score:1
// keywords: [GentleSpaces, ThreadCard, NeedsYouInbox, WorkspaceGroup]
// GOAL: Show what needs the person first, then how much each thread has left, per workspace.
//
// gentle-spaces: Herdr spaces as the sidebar's workspaces, each with its threads (#7, design
// "Barra lateral · progreso v2", odd/tasks/7-sidebar-progress-v2.md). Cloned from Herdr 0.1.15's
// `spaces` (mod.clone semantics) and restyled: a workspace header selects on click, drag reorders,
// right-click opens the space menu, + opens a new space; S14's machine groups are kept.
//
// From the top: the tabs (All / In progress / Waiting / Done, with counts); the Needs you inbox,
// only while something waits (every waiting or blocked thread of every workspace, the longest
// stuck first, with its reason, how long, bold past 30 min, and Reply / Open); then each
// workspace: a chevron that folds it, its avatar and name, one dot per open state with its count,
// and its thread cards (threads.js): the state icon, title and time; the next step or why it is
// stuck; a done / total bar, or "No step list"; the shown thread adds its 8 ODD stage dots. Done
// threads fold into "N done", which opens them. The tab, folded workspaces and opened "done"
// rows are kept across restarts.
// Threads: every Herdr agent of the window (with its snapshot when it runs Gentle Shell), in its
// space; every Gentle Shell session outside Herdr app (T11), in the space whose folder holds its
// project, else in a project group of its own. This list replaces the sidebar's separate agents
// block (S9), so it sets Herdr's agent order (agent.next / agent.prev) to the order shown.
// Times are minutes: one redraw a minute while a time is shown (herdr/PERF.md, S13).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, agents, terminals, machines, run, openOverlay, layout, setAgentOrder } from "herdr";
import { tokens, eyebrow, money, kindBadge, bar, sessionTitle } from "./tokens.js";
import { FeedSource, followHerdr, selectSession, projectOf, projectName, spaceFor, machineOf, needsYou, SESSION_KINDS } from "./snapshot.js";
import { machineGroups, STATE_WORD } from "./machines.js";
import { threadOf, ago, overdue, counts, dots, inbox, fold, FILTERS, ODD_STAGES, STATES } from "./threads.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// .sb-sec padding 10 10 6; the Projects header (32px button + 6px); a machine header and a
// machine's "New space there" row (S14); the inbox shows NEED_ROWS rows, then "+N more".
const PAD_TOP = 10, PAD_BOTTOM = 6, HEADER = 38;
const MACHINE = 26, EMPTY = 28;
const NEED_ROWS = 4;
const MOD = "gentle-spaces";
const ICON = (name) => `mods/gentle-spaces/icons/${name}.svg`;
const ACTION = { waiting: "Reply", blocked: "Open" };

// "gentle-pi" → "gp", "herdr-zoo" → "hz", "web" → "we".
export function initials(name) {
  const parts = String(name ?? "?").toLowerCase().split(/[-_.\s/]+/).filter(Boolean);
  if (parts.length >= 2) return parts[0][0] + parts[1][0];
  return (parts[0] ?? "?").slice(0, 2);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// "1 Herdr · 2 TUI": the sessions of each kind, the kind's own word (snapshot.js SESSION_KINDS).
const kinds = (info) => [[info.herdr, SESSION_KINDS.herdr.label], [info.tui, SESSION_KINDS.tui.label], [info.remote, SESSION_KINDS.remote.label]]
  .filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(" · ");

// pi titles its terminal "π - <folder>"; π is a letter, so it is cut by name first.
const clean = (s) => sessionTitle(s).replace(/^[^\p{L}\p{N}]+/u, "").trim();
// A Herdr agent's title (as Herdr's `agents` title()): the Gentle Shell session name, else a tab
// someone named, else the agent's own terminal title, else the program.
function agentTitle(a, tab, feed) {
  if (feed?.identity?.sessionName) return feed.identity.sessionName;
  if (tab?.named) return tab.name;
  const live = clean(a.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((a.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  if (live && live !== a.program?.name && !path && !live.includes("@")) return live;
  return tab?.name && !/^\d+$/.test(tab.name) ? tab.name : a.program?.name ?? a.address;
}

// A thread's kind (snapshot.js SESSION_KINDS): a Herdr agent here or on another machine, or a TUI.
const kindOf = (t) => (!t.agent ? SESSION_KINDS.tui : machineOf(t.agent.address) ? SESSION_KINDS.remote : SESSION_KINDS.herdr);

// localStorage is shared by every mod of the app: this view's keys carry its name.
const STORE = "gentle-spaces.";
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(STORE + key) ?? "null") ?? fallback; } catch { return fallback; }
}

export default class GentleSpaces extends View {
  init(_props, cx) {
    this.pressed = null;
    this.over = null;
    const filter = load("filter", "all");
    this.filter = FILTERS.some((f) => f.id === filter) ? filter : "all";
    const ids = (v) => (Array.isArray(v) ? v.filter((id) => typeof id === "string") : []);
    this.closed = new Set(ids(load("closed", [])));
    this.expanded = new Set(ids(load("expanded", [])));
    this.order = "";
    this.timed = false;
    this.source = new FeedSource();
    this.source.start(cx);
    cx.timer.every(60000, (cx) => { if (this.timed) cx.notify(); });
  }

  save() {
    localStorage.setItem(`${STORE}filter`, JSON.stringify(this.filter));
    localStorage.setItem(`${STORE}closed`, JSON.stringify([...this.closed]));
    localStorage.setItem(`${STORE}expanded`, JSON.stringify([...this.expanded]));
  }

  toggle(set, id, cx) {
    if (set.has(id)) set.delete(id);
    else set.add(id);
    this.save();
    cx.notify();
  }

  // Every thread, by group: a Herdr space's id, else `project-<path>` for a project no space holds
  // (newest session first). Herdr agents keep Herdr's order, with the session snapshot.js
  // allSessions matched to their terminal; kept sub-agents (with a parent) belong to their
  // parent's tree in the inspector.
  collect(sp) {
    const all = terminals();
    const terms = new Map(all.map((t) => [t.address, t]));
    const kids = new Set(all.filter((t) => t.parent).map((t) => t.address));
    const tabs = new Map(sp.flatMap((s) => s.tabs ?? []).map((t) => [t.id, t]));
    const sessions = this.source.sessions();
    const hosted = new Map(sessions.filter((s) => s.terminal).map((s) => [s.terminal.address, s]));
    const by = new Map();
    const projects = new Map();
    const add = (id, t) => {
      const list = by.get(id);
      if (list) list.push(t);
      else by.set(id, [t]);
    };
    const list = agents().filter((a) => a.pinned || !kids.has(a.address)).sort((x, y) => (x.seq ?? 0) - (y.seq ?? 0));
    for (const a of list) {
      const session = hosted.get(a.address) ?? { key: `agent|${a.address}`, feed: null, terminal: terms.get(a.address) ?? null };
      const feed = session.feed;
      const t = threadOf({ key: session.key, title: agentTitle(a, tabs.get(a.tab), feed), feed, herdr: a.status, need: feed ? needsYou(feed) : null });
      add(a.space, { ...t, agent: a, session, cost: Number(feed?.cost?.total) || 0 });
    }
    const outside = sessions.filter((s) => s.feed && !s.terminal)
      .sort((x, y) => String(y.feed.updatedAt).localeCompare(String(x.feed.updatedAt)));
    for (const s of outside) {
      const project = projectOf(s.feed);
      const space = spaceFor(project, sp);
      const id = space ? space.id : `project-${project}`;
      if (!space && !projects.has(id)) projects.set(id, { id, name: projectName(project), path: project });
      const t = threadOf({ key: s.key, title: s.feed.identity?.sessionName || projectName(project) || "Gentle Shell", feed: s.feed, need: needsYou(s.feed) });
      add(id, { ...t, agent: null, session: s, cost: Number(s.feed.cost?.total) || 0 });
    }
    return { by, projects: [...projects.values()] };
  }

  // A thread's click: a Herdr agent gets the keyboard on its pane, any other session is shown.
  open(t) {
    if (!t.agent) return selectSession(t.session);
    followHerdr();
    run("pane.focus", { pane: t.agent.pane });
  }

  // agent.next / agent.prev follow the list: Herdr's agents in the order shown, set when it changes.
  follow(ids, by) {
    const order = ids.flatMap((id) => (by.get(id) ?? []).filter((t) => t.agent).map((t) => t.agent.address));
    const key = order.join("\n");
    if (key === this.order) return;
    this.order = key;
    setAgentOrder(order);
  }

  // All / In progress / Waiting / Done, each with its count.
  tabs(c, n) {
    return h_flex().id("tabs").flex_none().h(30).p(2).gap(2).mb(8).rounded(8).bg(c.raised)
      .children(FILTERS.map((f) => {
        const on = this.filter === f.id;
        const count = n[f.id];
        return h_flex().id(`tab-${f.id}`).flex_auto().min_w(0).h_full().gap(4).px(4).items_center().justify_center().rounded(6).cursor_pointer()
          .text_size(12).line_height("16px").text_color(on ? c.text : c.muted)
          .when(on, (el) => el.bg(c.chrome))
          .hover((s) => s.text_color(c.text))
          .on_click((_e, cx) => { this.filter = f.id; this.save(); cx.notify(); })
          .child(div().min_w(0).truncate().child(f.label))
          .when(count > 0, (el) => el.child(div().id(`tab-count-${f.id}`).flex_none().font_family(c.mono).text_size(11).text_color(c.faint).child(String(count))));
      }));
  }

  // One inbox row: the state icon, title and reason; how long (bold past 30 min) and the action.
  needRow(c, t, now) {
    const s = STATES[t.state];
    return h_flex().id(`need-${t.key}`).w_full().min_w(0).flex_none().px(6).py(5).gap(8).items_start().rounded(6).cursor_pointer()
      .hover((st) => st.bg(c.selected))
      .tooltip(`${s.word}: ${t.line}`)
      .on_click(() => this.open(t))
      .child(svg(ICON(`state-${t.state}`)).size(14).mt(2).flex_none().text_color(c[s.tone]))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).line_height("18px").font_weight(500).text_color(c.text).child(t.title))
        .child(div().truncate().text_size(12).line_height("17.25px").text_color(c.muted).child(t.line)))
      .child(v_flex().flex_none().items_end()
        .child(div().font_family(c.mono).text_size(12).line_height("18px").text_color(c[s.tone])
          .when(overdue(t.since, now), (el) => el.font_weight(700)).child(ago(t.since, now)))
        .child(div().text_size(12).line_height("17.25px").font_weight(500).text_color(c.text).child(ACTION[t.state])));
  }

  inbox(c, waits, now) {
    const more = waits.length - NEED_ROWS;
    return v_flex().id("needs").flex_none().mb(8).p(4).rounded(8).border(1).border_color(c.warn)
      .child(h_flex().h(22).flex_none().px(6).items_center().child(eyebrow(c, `Needs you · ${waits.length}`, c.warn)))
      .children(waits.slice(0, NEED_ROWS).map((t) => this.needRow(c, t, now)))
      .when(more > 0, (el) => el.child(div().h(22).flex_none().px(6).text_size(12).line_height("17.25px").text_color(c.muted).child(`+${more} more waiting`)));
  }

  // The 8 ODD stages of the shown thread: done ones green, its own one blue.
  stages(c, t) {
    return h_flex().pl(22).h(8).gap(3).items_center()
      .children(ODD_STAGES.map((name, i) => div().id(`stage-${t.key}-${i}`).h(4).flex_1().rounded(2).tooltip(name)
        .bg(i < t.stage ? c.ok : i === t.stage ? c.info : c.raised)));
  }

  // A thread card (threads.js): icon, title, kind badge off Herdr, time; next or why; the bar.
  card(c, t, on, now) {
    const s = STATES[t.state];
    const stuck = t.state === "waiting" || t.state === "blocked";
    const kind = kindOf(t);
    return v_flex().id(`thread-${t.key}`).w_full().min_w(0).flex_none().pl(22).pr(6).py(5).gap(2).rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(c.selected))
      .hover((st) => st.bg(c.selected))
      .tooltip(`${s.word}${t.line ? ` · ${t.line}` : ""}`)
      .on_click(() => this.open(t))
      .child(h_flex().h(19.5).min_w(0).gap(8).items_center()
        .child(svg(ICON(`state-${t.state}`)).size(14).flex_none().text_color(c[s.tone]))
        .child(div().flex_1().min_w(0).truncate().text_size(14).line_height("19.5px").text_color(c.text).child(t.title))
        .when(kind !== SESSION_KINDS.herdr, (el) => el.child(kindBadge(c, kind, MOD, machineOf(t.agent?.address))))
        .child(div().flex_none().font_family(c.mono).text_size(12).text_color(c[t.tone])
          .when(stuck && overdue(t.since, now), (el) => el.font_weight(700)).child(ago(t.since, now))))
      .when(Boolean(t.line), (el) => el.child(div().pl(22).truncate().text_size(12).line_height("17.25px").text_color(stuck ? c[s.tone] : c.muted).child(t.line)))
      .child(t.bar
        ? h_flex().pl(22).h(14).gap(8).items_center()
          .child(bar(c, (t.bar.done / t.bar.total) * 100, s.tone))
          .child(div().flex_none().font_family(c.mono).text_size(11).text_color(c.muted).child(`${t.bar.done}/${t.bar.total}`))
        : div().pl(22).text_size(12).line_height("17.25px").text_color(c.faint).child("No step list"))
      .when(on && t.stage >= 0, (el) => el.child(this.stages(c, t)));
  }

  // "N done": the folded done threads of a workspace; a click opens or folds them.
  doneRow(c, gid, n, open) {
    return h_flex().id(`done-${gid}`).h(24).flex_none().pl(22).pr(6).gap(8).items_center().rounded(6).cursor_pointer()
      .text_size(12).line_height("17.25px").text_color(c.muted)
      .hover((s) => s.bg(c.selected).text_color(c.text))
      .on_click((_e, cx) => this.toggle(this.expanded, gid, cx))
      .child(svg(ICON("state-done")).size(13).flex_none().text_color(c.ok))
      .child(div().flex_1().min_w(0).truncate().child(`${n} done`))
      .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).flex_none());
  }

  // A workspace header's shared parts: the fold chevron, the avatar, the name and the state dots.
  headParts(el, c, gid, name, threads, on) {
    const open = !this.closed.has(gid);
    return el
      .when(on, (e) => e.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(c.accent)))
      .child(div().id(`fold-${gid}`).size(16).flex_none().flex().items_center().justify_center().rounded(4).text_color(c.faint)
        .hover((s) => s.text_color(c.text))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.toggle(this.closed, gid, cx); })
        .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12)))
      .child(div().size(22).flex_none().rounded(6).bg(c.raised).flex().items_center().justify_center()
        .font_family(c.mono).font_weight(500).text_size(11).line_height("10.5px").text_color(on ? c.accentSoft : c.muted)
        .child(initials(name)))
      .child(div().flex_1().min_w(0).truncate().text_size(14).line_height("19.5px").font_weight(500).text_color(c.text).child(name))
      .children(dots(threads).map(([state, n]) => h_flex().id(`dot-${gid}-${state}`).flex_none().gap(3).items_center()
        .font_family(c.mono).text_size(11).text_color(c.muted).tooltip(`${n} ${STATES[state].word.toLowerCase()}`)
        .child(div().size(6).rounded(3).bg(c[STATES[state].tone])).child(String(n))));
  }

  // The header's tooltip: its sessions per kind and their live spend (none for another machine's).
  about(threads, remote) {
    const info = { herdr: 0, tui: 0, remote: 0, cost: 0 };
    for (const t of threads) { info[kindOf(t).kind]++; info.cost += t.cost; }
    if (!threads.length) return "No session";
    return remote ? kinds(info) : `${kinds(info)} · ${money(info.cost)}`;
  }

  // A Herdr space's header: click selects, drag reorders, right-click opens the space menu.
  spaceHead(c, w, threads, on) {
    const el = h_flex().id(`space-${w.id}`).relative().w_full().min_w(0).overflow_hidden().h(32).flex_none().px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (e) => e.bg(c.selected))
      .hover((s) => s.bg(c.selected))
      .tooltip(this.about(threads, Boolean(w.machine)))
      .when(this.pressed === w.id && this.over !== w.id, (e) => e.opacity(0.5))
      .on_mouse_down("left", () => { this.pressed = w.id; this.over = w.id; })
      .on_mouse_move((_e, cx) => {
        if (this.pressed !== null && this.over !== w.id) { this.over = w.id; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        this.pressed = null;
        this.over = null;
        if (from !== null && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) { followHerdr(); run("space.select", { id: w.id }); }
        cx.notify();
      })
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } }));
    return this.headParts(el, c, w.id, w.name, threads, on);
  }

  // A project no Herdr space holds (T11): a click shows its thread that waits, else its newest one.
  // It has no space menu and does not reorder.
  projectHead(c, p, threads, on) {
    const pick = inbox(threads)[0] ?? threads[0];
    const el = h_flex().id(p.id).relative().w_full().min_w(0).overflow_hidden().h(32).flex_none().px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (e) => e.bg(c.selected))
      .hover((s) => s.bg(c.selected))
      .tooltip(`${p.path} · runs outside Herdr app · ${this.about(threads, false)}`)
      .on_click(() => { if (pick) this.open(pick); });
    return this.headParts(el, c, p.id, p.name, threads, on);
  }

  // A workspace: its header and, unless folded, its cards for the tab and its "N done" row. Under
  // a tab other than All, a workspace with no thread for it is left out.
  group(c, gid, head, threads, shownKey, now) {
    const { shown, folded } = fold(threads, this.filter);
    if (this.filter !== "all" && !shown.length) return [];
    if (this.closed.has(gid)) return [head];
    const on = (t) => (shownKey ? t.key === shownKey : Boolean(t.agent?.focused));
    const open = this.expanded.has(gid);
    return [
      head,
      ...shown.map((t) => this.card(c, t, on(t), now)),
      ...(folded.length ? [this.doneRow(c, gid, folded.length, open)] : []),
      ...(open ? folded.map((t) => this.card(c, t, on(t), now)) : []),
    ];
  }

  // A machine's header (S14), Herdr's `spaces` machine header in the section's look: its icon,
  // name and state; + opens a new space there while it is reachable; an unavailable machine opens
  // Settings › Machines, where Herdr shows what it needs (a login, a new host key, herdr-core).
  machineHead(c, g) {
    const id = g.name ?? "local";
    const off = g.state === "unavailable";
    const word = g.name ? STATE_WORD[g.state] : "";
    const tone = g.state === "ready" ? c.ok : g.state === "loading" ? c.muted : c.warn;
    return h_flex().id(`machine-${id}`).h(MACHINE).flex_none().px(6).gap(7).items_center().rounded(6)
      .font_family(c.mono).text_size(12).line_height("15.4px").text_color(c.muted)
      .tooltip(g.name ? `${g.name} · ${word}${off ? " · click for Settings › Machines" : ""}` : "This computer")
      .when(off, (el) => el.cursor_pointer().hover((s) => s.bg(c.selected)).on_click(() => run("app.settings", { section: "machines" })))
      .child(svg(`mods/gentle-spaces/icons/${g.name ? "server" : "monitor"}.svg`).size(13).flex_none())
      .child(div().flex_1().min_w(0).truncate().font_weight(500).child(String(g.name ?? "This computer").toUpperCase()))
      .when(Boolean(word), (el) => el.child(div().flex_none().text_color(tone).child(word)))
      .when(!off, (el) => el.child(div().id(`machine-new-${id}`).size(20).flex_none().flex().items_center().justify_center().rounded(5)
        .cursor_pointer().hover((s) => s.bg(c.selected).text_color(c.text))
        .tooltip(`New space on ${g.name ?? "this computer"}`)
        .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: g.name ?? "" }); })
        .child(svg("mods/gentle-spaces/icons/plus.svg").size(11))));
  }

  // A machine with no space yet: one calm row that opens a new space there.
  machineEmpty(c, g) {
    const id = g.name ?? "local";
    const off = g.state !== "ready";
    return h_flex().id(`machine-empty-${id}`).h(EMPTY).flex_none().px(6).gap(7).items_center().rounded(6)
      .text_size(13).line_height("18px").text_color(c.faint)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(c.selected).text_color(c.text))
        .on_click(() => run("space.new", { machine: g.name ?? "" }))
        .child(svg("mods/gentle-spaces/icons/plus.svg").size(11).flex_none()).child("New space there"))
      .when(off, (el) => el.child(g.state === "loading" ? "Loading…" : "Not reachable now"));
  }

  // The narrow sidebar: a dot and count for the inbox, then one numbered button per space.
  compact(c, sp, waits, by) {
    return v_flex().id("root").size_full().min_h(0).bg(c.chrome).font_family(c.sans).text_size(14).pt(PAD_TOP).pb(PAD_BOTTOM).items_center()
      .when(waits.length > 0, (el) => el.child(h_flex().id("needs").w(32).h(26).mb(8).gap(4).rounded(6).justify_center().items_center().cursor_pointer()
        .hover((s) => s.bg(c.selected)).tooltip(`${plural(waits.length, "thread")} need${waits.length === 1 ? "s" : ""} you`)
        .on_click(() => this.open(waits[0]))
        .child(div().size(5).rounded(3).bg(c.warn))
        .child(div().font_family(c.mono).text_size(12).text_color(c.warn).child(String(waits.length)))))
      .child(v_flex().id("space-list").flex_1().min_h(0).overflow_y_scrollbar().items_center()
        .children(sp.map((w, i) => h_flex().id(`space-${w.id}`).w(32).h(26).rounded(6).justify_center().items_center().cursor_pointer()
          .when(w.active, (el) => el.bg(c.selected))
          .hover((s) => s.bg(c.selected))
          .on_click(() => run("space.select", { id: w.id }))
          .child(div().text_color(w.active ? c.text : c.muted).child(String(i + 1)))
          .when(inbox(by.get(w.id) ?? []).length > 0, (el) => el.child(div().size(5).rounded(3).bg(c.warn))))));
  }

  render() {
    const c = tokens();
    const now = Date.now();
    const sp = spaces();
    const { by, projects } = this.collect(sp);
    const all = [...by.values()].flat();
    const waits = inbox(all);
    this.timed = all.some((t) => t.since !== null);
    const plain = [...sp.map((w) => w.id), ...projects.map((p) => p.id)];
    if (narrow()) {
      this.follow(plain, by);
      return this.compact(c, sp, waits, by);
    }
    // S14: grouped by machine once one is not this computer (machines.js); null keeps the plain list.
    let groups = null;
    try { groups = machineGroups(sp, machines()); } catch { groups = null; }
    // agent.next / agent.prev follow the rows below: by machine group, this computer's projects last in its group.
    this.follow(groups
      ? groups.flatMap((g) => [...g.spaces.map((w) => w.id), ...(g.name === null ? projects.map((p) => p.id) : [])])
      : plain, by);
    // The highlighted workspace is the shown session's (snapshot.js targetSession): a session outside
    // Herdr app shows its own project, else Herdr's shown space.
    const shown = this.source.target(this.last);
    if (shown) this.last = shown.key;
    const shownKey = shown ? shown.key : null;
    const outside = shown && !shown.terminal && shown.feed ? projectOf(shown.feed) : null;
    const outsideSpace = outside ? spaceFor(outside, sp) : null;
    const isOn = (w) => (outside ? outsideSpace?.id === w.id : w.active);
    const space = (w) => {
      const threads = by.get(w.id) ?? [];
      return this.group(c, w.id, this.spaceHead(c, w, threads, isOn(w)), threads, shownKey, now);
    };
    const project = (p) => {
      const threads = by.get(p.id) ?? [];
      return this.group(c, p.id, this.projectHead(c, p, threads, Boolean(outside) && !outsideSpace && p.path === outside), threads, shownKey, now);
    };
    const rows = () => (groups
      ? groups.flatMap((g) => [this.machineHead(c, g), ...(g.spaces.length ? g.spaces.flatMap(space) : [this.machineEmpty(c, g)]),
        // Projects no space holds run on this computer: they close its group.
        ...(g.name === null ? projects.flatMap(project) : [])])
      : [...sp.flatMap(space), ...projects.flatMap(project)]);
    return v_flex().id("root").size_full().min_h(0).bg(c.chrome).font_family(c.sans).text_size(14)
      .pt(PAD_TOP).px(10).pb(PAD_BOTTOM)
      .child(this.tabs(c, counts(all)))
      .when(waits.length > 0, (el) => el.child(this.inbox(c, waits, now)))
      .child(h_flex().h(HEADER).flex_none().px(6).pb(6).items_center().justify_between()
        .child(eyebrow(c, "Projects"))
        .child(div().id("space-new").size(32).flex_none().flex().items_center().justify_center().rounded(8).text_color(c.muted)
          .hover((s) => s.bg(c.selected).text_color(c.text)).tooltip("Open a project")
          .on_click(() => run("space.new")).child(svg("mods/gentle-spaces/icons/plus.svg").size(13))))
      .child(v_flex().id("space-list").flex_1().min_h(0).overflow_y_scrollbar()
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(rows()));
  }
}
