// LAYER: Interface (pure rules of Bit's view; no host calls)
// Bit, the summary mascot that floats over the chat (odd/tasks/bit-summary-mascot.md;
// design/bit/01-summary, 02-states, 03-provider): what it shows for the snapshot's `bit` field
// (S16, written by the session's extension), where it sits, and what its two desktop actions send.
// bit-view.js draws it. Pure: no host calls, so tests import it directly.

export const BIT_ACTIONS = { refresh: "refresh_bit", settings: "set_bit_settings" };
export const DEFAULT_POS = { left: 24, top: 90 }; // the mockup's 24px margin, 18px under the header
export const DRAG_PX = 4; // a press that moves further is a drag, not a click
export const AVATAR = 76;
export const BUBBLE_W = 268;
export const PANEL_W = 440;
const MARGIN = 8;
const GAP = 10; // .pet: avatar, then the bubble 10px under it
const BUBBLE_H = 240; // about the bubble's height with three two-line rows, for where it fits
const PANEL_H = 470;
const PANEL_DX = 286; // the mockup's panel: 310px from the chat's edge for an avatar at 24px
const STORE_KEY = "gentle-chat.bit.positions"; // localStorage is shared by every mod of the app
const STORE_MAX = 50;
const CAP_ERROR = "Enter a daily cap above $0 and up to $100.";

export const REFRESH_OPTIONS = [
  { value: "todos", label: "When todos change" },
  { value: "todos_and_commands", label: "When todos change or a command ends" },
  { value: "manual", label: "Only on demand" },
];
const DEFAULT_SETTINGS = { model: "auto", dailyCapUsd: 2, refresh: "todos" }; // S8

// S14: the face (icons/<face>.svg), the status dot's palette tone, and how it moves.
const LOOKS = {
  green: { face: "bit-green", tone: "ok", motion: "still", label: "All green" },
  working: { face: "bit-working", tone: "accent", motion: "bounce", label: "Working" },
  waiting: { face: "bit-waiting", tone: "warn", motion: "still", label: "Waiting for you" },
  failed: { face: "bit-failed", tone: "err", motion: "still", label: "Something failed" },
  idle: { face: "bit-idle", tone: "faint", motion: "sleep", label: "No activity" },
};
export const bitLook = (state) => ({ ...(LOOKS[state] ?? LOOKS.idle) });

const num = (n) => (typeof n === "number" && Number.isFinite(n) ? n : null);
const str = (s) => (typeof s === "string" ? s : "");

// The snapshot's `bit` field, read defensively; null hides Bit (no field, or not an object).
export function bitOf(snap) {
  const b = snap?.bit;
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const s = b.summary && typeof b.summary === "object" ? b.summary : null;
  const set = b.settings && typeof b.settings === "object" ? b.settings : {};
  return {
    state: LOOKS[b.state] ? b.state : "idle",
    summary: s ? { progress: str(s.progress), task: str(s.task), next: str(s.next) } : null,
    updatedAt: num(b.updatedAt),
    model: b.model && typeof b.model === "object" ? { id: str(b.model.id), name: str(b.model.name) } : null,
    latencyMs: num(b.latencyMs),
    costUsd: num(b.costUsd),
    error: typeof b.error === "string" && b.error.trim() ? b.error.trim() : null,
    capReached: b.capReached === true,
    spentTodayUsd: num(b.spentTodayUsd) ?? 0,
    settings: {
      model: typeof set.model === "string" && set.model ? set.model : DEFAULT_SETTINGS.model,
      dailyCapUsd: num(set.dailyCapUsd) ?? DEFAULT_SETTINGS.dailyCapUsd,
      refresh: REFRESH_OPTIONS.some((o) => o.value === set.refresh) ? set.refresh : DEFAULT_SETTINGS.refresh,
    },
    providers: Array.isArray(b.providers) ? b.providers.filter((r) => r && typeof r.id === "string" && r.id) : [],
  };
}

// The bubble opens by itself when Bit starts waiting; otherwise it stays as the person left it.
export const nextOpen = (before, state, open) => (state === "waiting" && before !== "waiting" ? true : open);

export const isDrag = (start, point) => Math.hypot(point.x - start.x, point.y - start.y) > DRAG_PX;

// Keeps the avatar inside the chat (`area`: its size; null before the first layout).
export function clampPos(pos, area, size = AVATAR) {
  if (!area) return { left: pos.left, top: pos.top };
  const fit = (v, room) => Math.max(MARGIN, Math.min(v, room - size - MARGIN));
  return { left: fit(pos.left, area.width), top: fit(pos.top, area.height) };
}

// Whether the bubble goes above the avatar: no room for it below.
export const bubbleAbove = (pos, area) => Boolean(area) && pos.top + AVATAR + GAP + BUBBLE_H > area.height - MARGIN;

// The provider panel: right of the avatar as in the mockup, moved in to stay inside the chat.
export function panelPos(pos, area) {
  const left = pos.left + PANEL_DX;
  if (!area) return { left, top: pos.top };
  return {
    left: Math.max(MARGIN, Math.min(left, area.width - PANEL_W - MARGIN)),
    top: Math.max(MARGIN, Math.min(pos.top, area.height - PANEL_H - MARGIN)),
  };
}

const validPos = (p) => p && Number.isFinite(p.left) && Number.isFinite(p.top);

// One position per session (S11): in `storage` (localStorage) when it works, else in memory for
// this run. Only the STORE_MAX newest sessions are kept. A write reads the stored ones first:
// every chat view of the app shares the storage.
export function createPositions(storage) {
  const read = () => {
    try {
      const raw = storage?.getItem(STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  let all = read() ?? {};
  return {
    get(id) {
      const p = id ? all[id] : null;
      return validPos(p) ? { left: p.left, top: p.top } : null;
    },
    set(id, pos) {
      if (!id || !validPos(pos)) return;
      all = { ...all, ...(read() ?? {}) };
      delete all[id];
      all[id] = { left: pos.left, top: pos.top };
      const ids = Object.keys(all);
      for (const old of ids.slice(0, Math.max(0, ids.length - STORE_MAX))) delete all[old];
      try { storage?.setItem(STORE_KEY, JSON.stringify(all)); } catch { /* memory only */ }
    },
  };
}

// The age of the summary for the bubble's header ("20 s ago").
export function relativeTime(ms, now = Date.now()) {
  if (num(ms) === null) return null;
  const s = Math.floor((now - ms) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const usd = (n) => (n === 0 ? "$0" : `$${n < 0.01 ? n.toFixed(4) : n < 1 ? n.toFixed(3) : n.toFixed(2)}`);
const ms = (n) => `${Math.round(n)} ms`;

// The footer (S15): model · latency · cost of the last summary, without the unknown parts.
export function footerParts(bit) {
  const out = [];
  if (bit.model?.name || bit.model?.id) out.push(bit.model.name || bit.model.id);
  if (bit.latencyMs !== null) out.push(ms(bit.latencyMs));
  if (bit.costUsd !== null) out.push(usd(bit.costUsd));
  return out;
}

// The three labelled lines (S12: English labels; the text is in the conversation's language).
export function bitLines(bit) {
  const s = bit.summary;
  if (!s) return null;
  return [
    { id: "progress", label: "How it's going", text: s.progress },
    { id: "task", label: "Task", text: s.task },
    { id: "next", label: "Next steps", text: s.next },
  ];
}

// One provider row of the panel (S5, S6): price per 1M tokens and measured latency.
export function providerCells(row) {
  const cost = num(row.costPer1M);
  return {
    id: row.id,
    provider: str(row.providerName) || str(row.provider) || row.id,
    model: str(row.model) || str(row.name) || row.id,
    price: cost === null ? "—" : cost === 0 ? "free" : `$${cost.toFixed(2)}`,
    latency: num(row.latencyMs) === null ? "—" : ms(row.latencyMs),
    auto: row.auto === true,
  };
}

// The daily cap field (S8): dollars, 0 < x <= 100.
export function parseCap(text) {
  const t = String(text ?? "").trim().replace(/^\$\s*/, "");
  const n = /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? Number(t) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 100 ? { ok: true, value: n } : { ok: false, error: CAP_ERROR };
}

// The panel's form, from the session's settings: with Auto on, the row it would pick is selected.
export function settingsForm(bit) {
  const s = bit.settings;
  const auto = s.model === "auto";
  const pick = bit.providers.find((r) => r.auto) ?? bit.providers[0] ?? null;
  return { auto, model: auto ? pick?.id ?? null : s.model, refresh: s.refresh, cap: String(s.dailyCapUsd) };
}

// What Save sends with set_bit_settings (S16), or why it cannot.
export function settingsPayload(form) {
  const cap = parseCap(form.cap);
  if (!cap.ok) return cap;
  if (!REFRESH_OPTIONS.some((o) => o.value === form.refresh)) return { ok: false, error: "Pick when Bit refreshes." };
  if (!form.auto && !form.model) return { ok: false, error: "Pick a model, or turn on Cheapest only." };
  return { ok: true, args: { model: form.auto ? "auto" : form.model, dailyCapUsd: cap.value, refresh: form.refresh } };
}
