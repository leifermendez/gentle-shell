// LAYER: Interface (Herdr mod view)
// Bit, the summary mascot floating over the chat (odd/tasks/bit-summary-mascot.md S1, S2, S11,
// S14-S16): the avatar with its status dot, the 3-line bubble and the provider panel, drawn from
// the snapshot's `bit` field (bit.js reads it). main.js mounts it on the chat's root only while
// that field is there. Numbers are design/bit/01-summary, 02-states and 03-provider's; colours are
// the mod's tokens (the mockup's --card is `raised`, --line `line`, --mute `muted`, --pk `accent`).
// Cost (herdr/PERF.md): no native loop. Working steps the face every BOUNCE_MS with one timer, only
// while working and shown; an open bubble wakes every AGE_MS for its "20 s ago"; nothing else ticks.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, Popover, InputState, Input } from "gpui-base";
import { alpha, mono, R } from "./tokens.js";
import { icon } from "./ui.js";
import { sendAction, errorText } from "./actions.js";
import {
  AVATAR, BIT_ACTIONS, BUBBLE_W, DEFAULT_POS, PANEL_W, REFRESH_OPTIONS,
  bitLines, bitLook, bitOf, bubbleAbove, clampPos, createPositions, footerParts, isDrag, nextOpen, panelPos,
  providerCells, relativeTime, settingsForm, settingsPayload, usd,
} from "./bit.js";

const FACES = "mods/gentle-chat/icons";
const BOUNCE_MS = 1200; // the mockup's 2.4 s bob, in two steps
const BLINK_MS = 140;
const AGE_MS = 30000;
const PENDING_MS = 60000; // "Summarizing…" gives up after this without a new summary
const NOTE = "Only sends the todos, the last reply and the PR state.";

const storage = () => {
  try { return typeof localStorage === "object" && localStorage ? localStorage : null; } catch { return null; }
};
const tone = (p, t) => ({ ok: p.ok, accent: p.accent, warn: p.warn, err: p.err }[t] ?? p.faint);
// .k (mockup): mono 11, uppercase, muted.
const label = (p, text) => div().font_family(mono()).text_size(11).text_color(p.muted).child(text.toUpperCase());

export class BitMascot {
  constructor(v) {
    this.v = v;
    this.positions = createPositions(storage());
    this.id = null; // the session Bit is drawn for
    this.pos = null; // its dragged position, once known
    this.state = null;
    this.open = false; // the bubble
    this.panel = false; // the provider panel
    this.press = null; // { x, y, from, moved } while the left button is down on the avatar
    this.area = null; // the chat's size, for the clamp
    this.lift = false; // working: the face's step up
    this.beat = 0;
    this.blink = false;
    this.stepping = false;
    this.aging = false;
    this.pending = null; // { at, since } after refresh, until a new summary
    this.busy = null;
    this.note = null; // the last action's refusal, in the bubble
    this.form = null;
    this.formError = null;
    this.menu = false; // the refresh select's menu
    this.cap = null;
    this.typing = false; // the daily cap field has the keyboard
  }

  data() { return bitOf(this.v.snap); }
  shown() { return Boolean(this.data()); }

  // The session and its state: each session has its own position; the bubble opens by itself
  // when Bit starts waiting.
  sync(bit) {
    const id = this.v.snap?.identity?.sessionId ?? this.v.key ?? null;
    if (id !== this.id) {
      Object.assign(this, { id, pos: null, state: null, open: false, panel: false, menu: false, typing: false, press: null, pending: null, note: null });
    }
    if (bit.state !== this.state) { this.open = nextOpen(this.state, bit.state, this.open); this.state = bit.state; }
    const p = this.pending;
    if (p && (bit.updatedAt !== p.at || bit.error || Date.now() - p.since > PENDING_MS)) this.pending = null;
  }

  position() {
    if (!this.pos) this.pos = this.positions.get(this.id);
    return clampPos(this.pos ?? DEFAULT_POS, this.area);
  }

  // ---- the avatar: a click toggles the bubble, a move beyond DRAG_PX drags it ----

  down(e, cx) {
    this.press = { x: e.position.x, y: e.position.y, from: this.position(), moved: false };
    cx.stop_propagation();
    cx.notify();
  }

  move(e, cx) {
    const pr = this.press;
    if (!pr || !e?.position || (!pr.moved && !isDrag(pr, e.position))) return;
    pr.moved = true;
    this.pos = clampPos({ left: pr.from.left + e.position.x - pr.x, top: pr.from.top + e.position.y - pr.y }, this.area);
    cx.notify();
  }

  up(e, cx) {
    if (!this.press) return;
    this.move(e, cx);
    const { moved } = this.press;
    this.press = null;
    if (moved) this.positions.set(this.id, this.pos);
    else this.open = !this.open;
    cx.notify();
  }

  // ---- actions (S16), through the session's inbox (actions.js sendAction) ----

  act(key, cx, work) {
    if (this.busy) return;
    this.busy = key;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.note = await work(cx);
      } catch (e) {
        this.note = String(e?.message ?? e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  refresh(cx) {
    const bit = this.data();
    if (!bit) return;
    this.pending = { at: bit.updatedAt, since: Date.now() };
    this.act("refresh", cx, async (cx) => {
      const r = await sendAction(cx, this.v.snap, BIT_ACTIONS.refresh, {});
      if (r.ok) return null;
      this.pending = null;
      return errorText(r);
    });
  }

  openPanel(cx) {
    const bit = this.data();
    if (!bit) return;
    this.form = settingsForm(bit);
    this.formError = null;
    this.menu = false;
    this.panel = true;
    this.open = false;
    this.capInput().set_value(this.form.cap);
    cx.notify();
  }

  closePanel(cx) {
    this.panel = false;
    this.menu = false;
    this.typing = false; // a field that is no longer drawn may never say blur
    cx.notify();
  }

  capInput() {
    if (!this.cap) {
      this.cap = InputState.new({ placeholder: "2" });
      this.cap.on("change", (_e, cx) => this.setCap(this.cap.value(), cx));
      this.cap.on("submit", (_e, cx) => this.save(cx));
      // While it has the keyboard, the chat's digit keys (answers to an open question) stay off.
      this.cap.on("focus", () => { this.typing = true; });
      this.cap.on("blur", () => { this.typing = false; });
    }
    return this.cap;
  }

  setAuto(on, cx) { this.form.auto = on; this.formError = null; cx.notify(); }
  pickModel(id, cx) { this.form.auto = false; this.form.model = id; this.formError = null; cx.notify(); }
  pickRefresh(value, cx) { this.form.refresh = value; this.menu = false; this.formError = null; cx.notify(); }
  setCap(text, cx) {
    if (!this.form || text === this.form.cap) return;
    this.form.cap = String(text ?? "");
    this.formError = null;
    cx.notify();
  }

  save(cx) {
    const out = settingsPayload(this.form);
    if (!out.ok) { this.formError = out.error; cx.notify(); return; }
    this.act("save", cx, async (cx) => {
      const r = await sendAction(cx, this.v.snap, BIT_ACTIONS.settings, out.args);
      if (r.ok) Object.assign(this, { panel: false, menu: false, typing: false });
      else this.formError = errorText(r);
      return null;
    });
  }

  // ---- timers: only for what changes on screen ----

  tick(bit, cx) {
    if (!this.v.showing()) return;
    if (bitLook(bit.state).motion === "bounce" && !this.stepping) {
      this.stepping = true;
      cx.timer.after(BOUNCE_MS, (cx) => {
        this.stepping = false;
        this.lift = !this.lift;
        this.beat = (this.beat + 1) % 3;
        if (this.beat === 0) {
          this.blink = true;
          cx.timer.after(BLINK_MS, (cx) => { this.blink = false; cx.notify(); });
        }
        cx.notify();
      });
    }
    if (this.open && bit.updatedAt !== null && !this.aging) {
      this.aging = true;
      cx.timer.after(AGE_MS, (cx) => { this.aging = false; if (this.open) cx.notify(); });
    }
  }

  // ---- drawing ----

  // The chat's root with Bit on top: the root becomes the positioning box and reports its size.
  mount(root, p, cx) {
    const bit = this.data();
    if (!bit) return root;
    this.sync(bit);
    this.tick(bit, cx);
    const pos = this.position();
    return root.relative()
      .on_size_change((size, cx) => {
        const a = this.area;
        if (!a || Math.abs(a.width - size.width) >= 1 || Math.abs(a.height - size.height) >= 1) { this.area = { width: size.width, height: size.height }; cx.notify(); }
      })
      .when(this.open, (el) => el.child(this.bubble(p, bit, pos)))
      .when(this.panel && Boolean(this.form), (el) => el.child(this.providerPanel(p, bit, pos)))
      .child(this.avatar(p, bit, pos));
  }

  // .pet .av: 76px, radius 22, the card with its line and floating shadow; the face 56px; the
  // status dot 14px with a 3px card ring, 3px outside the corner (S15: it shows even collapsed).
  avatar(p, bit, pos) {
    const look = bitLook(bit.state);
    const bounce = look.motion === "bounce";
    const face = bounce && this.blink ? "bit-working-blink" : look.face;
    return div().id("bit-avatar").absolute().left(pos.left).top(pos.top).w(AVATAR).h(AVATAR).rounded(22)
      .bg(p.raised).border(1).border_color(p.line).shadow_lg().flex().items_center().justify_center().cursor_pointer()
      .on_mouse_down("left", (e, cx) => this.down(e, cx))
      // A quick click can be released before the next render adds the window handlers.
      .on_mouse_up("left", (e, cx) => this.up(e, cx))
      .when(Boolean(this.press), (el) => el
        .on_window_mouse_move((e, cx) => this.move(e, cx))
        .on_window_mouse_up("left", (e, cx) => this.up(e, cx)))
      .child(image(`${FACES}/${face}.svg`).size(56).flex_none().when(bounce && this.lift, (el) => el.mb(8)))
      .child(div().id("bit-dot").absolute().top(-6).right(-6).w(20).h(20).rounded_full().border(3).border_color(p.raised)
        .bg(tone(p, look.tone)));
  }

  // .icb: a 26px (24 in the footer) icon button, radius 7, muted; hover fill.
  iconButton(p, id, name, size, tip, onClick) {
    return div().id(id).w(size).h(size).flex_none().flex().items_center().justify_center().rounded(7).text_color(p.muted)
      .cursor_pointer().hover((s) => s.bg(p.selected).text_color(p.text)).tooltip(tip)
      .on_click((_e, cx) => onClick(cx))
      .child(icon(name, 13));
  }

  // .bl: an 18px tinted square with its icon, then the mono label and the line (13px / 1.45).
  line(p, id, name, color, title, text) {
    return h_flex().id(`bit-line-${id}`).w_full().items_start().gap(8).px(14).pb(10).text_size(13).line_height(1.45)
      .child(div().w(18).h(18).mt(1).flex_none().flex().items_center().justify_center().rounded(6).bg(alpha(color, 0.15)).text_color(color)
        .child(icon(name, 12)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().mb(1).font_family(mono()).text_size(10).font_weight(500).text_color(p.muted).child(title.toUpperCase()))
        .when(Boolean(text), (el) => el.child(div().text_color(p.text).child(text))));
  }

  // .bub: 268px, radius 14, the card; its tip points at the avatar.
  bubble(p, bit, pos) {
    const area = this.area;
    const above = bubbleAbove(pos, area);
    const left = area ? Math.max(8, Math.min(pos.left, area.width - BUBBLE_W - 8)) : pos.left;
    const tipAt = Math.max(14, Math.min(pos.left + AVATAR / 2 - 8 - left, BUBBLE_W - 30));
    const lines = bitLines(bit);
    const age = relativeTime(bit.updatedAt);
    const sub = this.pending ? "Summarizing…" : age ? `summary · ${age}` : "summary";
    const foot = footerParts(bit);
    const tip = above
      ? [icon("bit-tip-down", 16).h(8).absolute().bottom(-8).left(tipAt).text_color(p.line),
        icon("bit-tip-down", 14).h(7).absolute().bottom(-6).left(tipAt + 1).text_color(p.raised)]
      : [icon("bit-tip", 16).h(8).absolute().top(-8).left(tipAt).text_color(p.line),
        icon("bit-tip", 14).h(7).absolute().top(-6).left(tipAt + 1).text_color(p.raised)];
    const sleeping = bit.state === "idle";
    const rows = [];
    if (bit.error) rows.push(this.line(p, "error", "x", p.err, bit.state === "failed" ? "What failed" : "Last summary failed", bit.error));
    if (lines) {
      const look = { progress: ["bit-progress", p.ok], task: ["bit-task", p.accentSoft], next: ["chev", p.info] };
      for (const l of lines) rows.push(this.line(p, l.id, look[l.id][0], look[l.id][1], l.label, l.text));
    } else {
      const about = this.pending ? "Bit is reading the session." : sleeping ? "Bit is asleep: no activity for 15 min."
        : bit.settings.refresh === "manual" ? "Press refresh to get one." : "Bit writes one when the session changes, or press refresh.";
      rows.push(v_flex().id("bit-empty").px(14).pb(10).gap(2)
        .child(div().text_size(13).text_color(p.text).child(this.pending ? "Summarizing…" : "No summary yet"))
        .child(div().text_size(12).text_color(p.muted).child(about)));
    }
    if (bit.capReached) {
      rows.push(div().id("bit-cap").mx(14).mb(10).px(10).py(6).rounded(R.sm).bg(alpha(p.warn, 0.12)).text_size(12).text_color(p.warn)
        .child(`Daily cap reached (${usd(bit.spentTodayUsd)} of ${usd(bit.settings.dailyCapUsd)}). Bit stops until tomorrow.`));
    }
    if (this.note) rows.push(div().px(14).pb(10).text_size(12).text_color(p.err).child(this.note));
    const bubble = v_flex().id("bit-bubble").absolute().left(left).w(BUBBLE_W).rounded(14).bg(p.raised).border(1).border_color(p.line)
      .shadow_lg().text_color(p.text)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .children(tip)
      .child(h_flex().items_center().gap(8).pt(10).pr(10).pb(8).pl(14)
        .child(div().text_size(14).font_semibold().child("Bit"))
        .child(div().font_family(mono()).text_size(11).text_color(p.muted).child(sub))
        .child(div().flex_1())
        .child(this.iconButton(p, "bit-refresh", "bit-refresh", 26, "Refresh the summary", (cx) => this.refresh(cx)))
        .child(this.iconButton(p, "bit-close", "x", 26, "Hide the summary", (cx) => { this.open = false; cx.notify(); })))
      .children(rows)
      .child(h_flex().items_center().gap(6).pt(8).pr(10).pb(8).pl(14).border_t(1).border_color(p.line)
        .font_family(mono()).text_size(11).text_color(p.muted).whitespace_nowrap()
        .when(foot.length > 0, (el) => el.child(h_flex().min_w(0).items_center().gap(5).overflow_hidden()
          .when(Boolean(bit.model), (el) => el.child(icon("bit-bolt", 12)))
          .child(div().min_w(0).truncate().child(foot[0]))))
        .children(foot.slice(1).flatMap((part) => ["·", part]))
        .child(div().flex_1())
        .child(this.iconButton(p, "bit-gear", "bit-gear", 24, "Configure Bit", (cx) => this.openPanel(cx))));
    return above && area ? bubble.bottom(area.height - pos.top + 10) : bubble.top(pos.top + AVATAR + 10);
  }

  // .pop (03-provider): 440px, radius 14: the head, Auto, the provider rows, refresh and the cap,
  // the privacy note and Save.
  providerPanel(p, bit, pos) {
    const at = panelPos(pos, this.area);
    const f = this.form;
    const rows = bit.providers.map(providerCells);
    const chosen = f.auto ? rows.find((r) => r.auto)?.id ?? null : f.model;
    const grid = (el) => el.w_full().items_center().gap(10);
    const head = h_flex().items_center().gap(10).pt(14).px(16).pb(10)
      .child(div().w(40).h(40).flex_none().flex().items_center().justify_center().rounded(12).bg(p.surface)
        .child(image(`${FACES}/${bitLook(bit.state).face}.svg`).size(28).flex_none()))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(16).font_semibold().child("Configure Bit"))
        .child(div().text_size(12).text_color(p.muted).child("Summarizes the session in 3 lines with the cheapest model.")))
      .child(div().id("bit-panel-close").w(32).h(32).flex_none().flex().items_center().justify_center().rounded(R.sm)
        .border(1).border_color(p.lineStrong).bg(p.raised).text_color(p.muted).cursor_pointer()
        .hover((s) => s.text_color(p.text)).tooltip("Close")
        .on_click((_e, cx) => this.closePanel(cx)).child(icon("x", 15)));
    const knob = div().absolute().top(2).w(16).h(16).rounded_full().bg("#ffffff");
    const toggle = h_flex().id("bit-auto").items_center().gap(10).pt(4).px(16).pb(10).cursor_pointer()
      .on_click((_e, cx) => this.setAuto(!f.auto, cx))
      .child(div().relative().w(36).h(20).flex_none().rounded_full().bg(f.auto ? p.accent : p.lineStrong)
        .child(f.auto ? knob.right(2) : knob.left(2)))
      .child(v_flex().flex_1().min_w(0).text_size(13)
        .child(div().font_weight(500).child("Cheapest only"))
        .child(div().text_size(12).text_color(p.muted).child("Among the providers you have connected.")));
    const tableHead = grid(h_flex()).py(6).px(14).border_t(1).border_b(1).border_color(p.line).bg(p.background)
      .child(div().w(18).flex_none())
      .child(div().flex_1().min_w(0).child(label(p, "Provider")))
      .child(div().w(64).flex_none().flex().justify_end().child(label(p, "1M tok")))
      .child(div().w(58).flex_none().flex().justify_end().child(label(p, "Latency")));
    const radio = (on) => div().w(15).h(15).flex_none().flex().items_center().justify_center().rounded_full().border(1.5)
      .border_color(on ? p.accent : p.lineStrong).when(on, (el) => el.child(div().w(7).h(7).rounded_full().bg(p.accent)));
    const providerRow = (r, i) => {
      const on = r.id === chosen;
      return grid(h_flex()).id(`bit-provider-${i}`).py(9).px(14).text_size(13).cursor_pointer()
        .when(i > 0, (el) => el.border_t(1).border_color(p.line))
        .when(on, (el) => el.bg(alpha(p.accent, 0.06)))
        .hover((s) => s.bg(p.selected))
        .on_click((_e, cx) => this.pickModel(r.id, cx))
        .child(radio(on))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().items_center().gap(6).min_w(0)
            .child(div().min_w(0).truncate().font_weight(500).child(r.provider))
            .when(r.auto, (el) => el.child(div().h(20).px(8).flex_none().flex().items_center().rounded_full()
              .bg(alpha(p.accent, 0.14)).text_color(p.accentSoft).text_size(11).font_weight(500).child("Auto"))))
          .child(div().truncate().font_family(mono()).text_size(11).text_color(p.muted).child(r.model)))
        .child(div().w(64).flex_none().flex().justify_end().font_family(mono()).text_size(12).text_color(p.muted).child(r.price))
        .child(div().w(58).flex_none().flex().justify_end().font_family(mono()).text_size(12).text_color(p.muted).child(r.latency));
    };
    const list = rows.length
      ? v_flex().id("bit-providers").max_h(300).overflow_y_scrollbar().children(rows.map(providerRow))
      : div().py(12).px(16).text_size(12).text_color(p.muted).child("No connected models. Sign in to a provider in Gentle Shell first.");
    const current = REFRESH_OPTIONS.find((o) => o.value === f.refresh) ?? REFRESH_OPTIONS[0];
    const field = (el) => el.h(32).px(12).flex().items_center().rounded(R.sm).border(1).border_color(p.lineStrong).bg(p.raised).text_size(14);
    const select = field(h_flex()).id("bit-refresh-select").justify_between().gap(8).cursor_pointer()
      .child(div().min_w(0).truncate().child(current.label)).child(icon("down", 13).text_color(p.muted));
    const option = (o) => h_flex().id(`bit-refresh-${o.value}`).w_full().items_center().gap(8).px(8).py(7).rounded(R.inner).cursor_pointer()
      .hover((s) => s.bg(p.selected))
      .on_click((_e, cx) => this.pickRefresh(o.value, cx))
      .child(div().w(18).h(18).flex_none().flex().items_center().justify_center()
        .when(o.value === f.refresh, (el) => el.child(icon("check", 13).text_color(p.accent))))
      .child(div().text_size(13).child(o.label));
    const menu = v_flex().mt(6).w(300).p(6).bg(p.raised).border(1).border_color(p.lineStrong).rounded(R.md).shadow_lg()
      .text_color(p.text).children(REFRESH_OPTIONS.map(option));
    const settings = h_flex().items_start().gap(10).py(12).px(16).border_t(1).border_color(p.line)
      .child(v_flex().flex_1().min_w(0).gap(4).child(label(p, "Refresh"))
        .child(Popover.new("bit-refresh-menu").anchor("top_left").open(this.menu)
          .on_open_change((open, cx) => { this.menu = open; cx.notify(); })
          .trigger(select).content(menu)))
      .child(v_flex().flex_1().min_w(0).gap(4).child(label(p, "Daily cap"))
        .child(field(h_flex()).gap(4).child(div().text_color(p.muted).child("$"))
          .child(Input.new(this.capInput()).flex_1().text_size(14).text_color(p.text))));
    const saving = this.busy === "save";
    return v_flex().id("bit-panel").absolute().left(at.left).top(at.top).w(PANEL_W).rounded(14).bg(p.raised).border(1)
      .border_color(p.line).shadow_lg().overflow_hidden().text_color(p.text)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(head).child(toggle).child(tableHead).child(list).child(settings)
      .when(Boolean(this.formError), (el) => el.child(div().px(16).pb(10).text_size(12).text_color(p.err).child(this.formError)))
      .child(h_flex().items_center().gap(8).py(10).px(16).border_t(1).border_color(p.line).bg(p.background).text_size(12).text_color(p.muted)
        .child(icon("bit-eye", 13))
        .child(div().flex_1().min_w(0).child(NOTE))
        .child(div().id("bit-save").h(30).px(12).flex_none().flex().items_center().rounded(R.sm).bg(p.accent).text_color(p.onAccent)
          .text_size(14).font_weight(500).cursor_pointer().when(saving, (el) => el.opacity(0.6))
          .on_click((_e, cx) => this.save(cx))
          .child(saving ? "Saving…" : "Save")));
  }
}
