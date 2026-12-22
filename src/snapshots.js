// Zeitplan für Snapshots, die das Tool auslöst (statt Cron auf dem Host).
// Der Host erstellt die Snapshots mit dem Wrapper autosnap-run. Das Tool entscheidet, WANN, und mit Plänen auch, für welche Gäste.
//
// Ein Plan hat vier Stufen (stündlich, täglich, wöchentlich, monatlich), jede mit Schalter, Zeitpunkt und Aufbewahrung (keep).
// Jeder Gast hat genau einen Plan: den Standard-Plan (Gäste mit dem Tag „autosnap“), einen zugewiesenen, einen eigenen oder keinen.
// Hosts mit älterem Skript (Wrapper vor v3) laufen weiter mit einer gemeinsamen Planung je Host (PLAN_DEFAULTS, ohne tägliche Stufe).
// Fällt ein Zeitpunkt auf den Pausentag: täglich entfällt, wöchentlich und monatlich am Folgetag. Ist der Host zur Zeit nicht erreichbar,
// wird nachgeholt, sobald er läuft. Nur stündliche Läufe verfallen kurz vor dem nächsten.

export const LABELS = ['hourly', 'daily', 'weekly', 'monthly'];
export const LABEL_DE = { hourly: 'stündlich', daily: 'täglich', weekly: 'wöchentlich', monthly: 'monatlich' };
const MIN = 60000;
export const SNAP_DEFAULTS = { mode: 'cron' }; // 'cron' = Host macht es selbst, 'tool' = das Tool löst aus
export const PLAN_DEFAULTS = { hourly: true, hourlyMinute: 5, weekly: true, weeklyDay: 0, weeklyTime: '00:25', monthly: true, monthlyDay: 1, monthlyTime: '00:45' };

const hm = (t) => { const [h, m] = String(t).split(':').map(Number); return [h, m]; };
const int = (v, lo, hi, name) => { const n = Number(v); if (v === '' || v == null || !Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name}: erlaubt sind ${lo} bis ${hi}`); return n; };
const time = (v, name) => { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw new Error(`${name}: Uhrzeit im Format HH:MM`); return String(v); };
export const planOf = (p) => ({ ...PLAN_DEFAULTS, ...(p ?? {}) });

/** Prüft eine Planung aus der Oberfläche. Wirft bei ungültigen Werten. */
export function cleanPlan(input) {
  return {
    hourly: !!input.hourly, hourlyMinute: int(input.hourlyMinute, 0, 59, 'Minute (stündlich)'),
    weekly: !!input.weekly, weeklyDay: int(input.weeklyDay, 0, 6, 'Wochentag'), weeklyTime: time(input.weeklyTime, 'Uhrzeit (wöchentlich)'),
    monthly: !!input.monthly, monthlyDay: int(input.monthlyDay, 1, 28, 'Tag im Monat'), monthlyTime: time(input.monthlyTime, 'Uhrzeit (monatlich)'),
  };
}

// ---- Pläne mit Stufen ----
export const EVERY = [1, 2, 3, 4, 6, 8, 12]; // „alle n Stunden“: teilt den Tag ohne Rest

/** Stufen aus der gemeinsamen Planung eines Hosts (altes Verfahren), damit Zeitpunkte und Hinweise nur einmal berechnet werden. */
export function legacyLevels(plan, keep = {}) {
  const p = planOf(plan);
  return {
    hourly: { on: p.hourly, every: 1, minute: p.hourlyMinute, keep: keep.hourly ?? 8 },
    daily: { on: false, time: '03:15', keep: 7 },
    weekly: { on: p.weekly, day: p.weeklyDay, time: p.weeklyTime, keep: keep.weekly ?? 1 },
    monthly: { on: p.monthly, day: p.monthlyDay, time: p.monthlyTime, keep: keep.monthly ?? 1 },
  };
}

/** Die drei Pläne zum Start. Zeitpunkte und stündliche Aufbewahrung kommen aus der bisherigen Planung. */
export function defaultPlans(plan = null, keep = {}) {
  const base = legacyLevels(plan, keep);
  const make = (id, name, on) => ({ id, name, levels: { hourly: { ...base.hourly, on: on.includes('hourly') }, daily: { ...base.daily, on: on.includes('daily') },
    weekly: { ...base.weekly, on: true, keep: 4 }, monthly: { ...base.monthly, on: false } } });
  return { standard: 'intensiv', plans: [make('intensiv', 'Intensiv', ['hourly', 'daily']), make('normal', 'Normal', ['daily']), make('sparsam', 'Sparsam', [])] };
}

/** Prüft die Stufen eines Plans aus der Oberfläche. Wirft bei ungültigen Werten. */
export function cleanLevels(input) {
  const { hourly = {}, daily = {}, weekly = {}, monthly = {} } = input && typeof input === 'object' ? input : {};
  if (!EVERY.includes(Number(hourly?.every))) throw new Error(`Stündlich: möglich ist alle ${EVERY.join(', ')} Stunden`);
  const out = {
    hourly: { on: !!hourly.on, every: Number(hourly.every), minute: int(hourly.minute, 0, 59, 'Stündlich, Minute'), keep: int(hourly.keep, 1, 99, 'Stündlich, behalten') },
    daily: { on: !!daily?.on, time: time(daily?.time, 'Täglich'), keep: int(daily?.keep, 1, 90, 'Täglich, behalten') },
    weekly: { on: !!weekly?.on, day: int(weekly?.day, 0, 6, 'Wochentag'), time: time(weekly?.time, 'Wöchentlich'), keep: int(weekly?.keep, 1, 52, 'Wöchentlich, behalten') },
    monthly: { on: !!monthly?.on, day: int(monthly?.day, 1, 28, 'Tag im Monat'), time: time(monthly?.time, 'Monatlich'), keep: int(monthly?.keep, 1, 36, 'Monatlich, behalten') },
  };
  if (!LABELS.some((l) => out[l].on)) throw new Error('Mindestens eine Stufe muss eingeschaltet sein. Für „keine Snapshots“ gibt es die Auswahl „Kein Snapshot“.');
  return out;
}

const day = (d, plus, t = '00:00') => { const [h, m] = hm(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus, h, m, 0); };
const month = (now, plus, lv) => { const [h, m] = hm(lv.time); return new Date(now.getFullYear(), now.getMonth() + plus, lv.day, h, m, 0); };
/** Fällt der Zeitpunkt auf den Pausentag, gilt der Folgetag. */
const shift = (d, pauseDay) => (pauseDay != null && d.getDay() === pauseDay ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, d.getHours(), d.getMinutes(), 0) : d);

/** Mögliche Zeitpunkte rund um „jetzt“, aufsteigend. */
function slotsAround(label, lv, now, pauseDay) {
  if (label === 'daily') return [-2, -1, 0, 1, 2].map((i) => day(now, i, lv.time)).filter((d) => pauseDay == null || d.getDay() !== pauseDay);
  if (label === 'weekly') { const back = (now.getDay() - lv.day + 7) % 7; return [-14, -7, 0, 7].map((i) => shift(day(now, i - back, lv.time), pauseDay)); }
  return [-2, -1, 0, 1, 2].map((i) => shift(month(now, i, lv), pauseDay));
}

/** Letzter geplanter Zeitpunkt (≤ now) einer Stufe. pauseDay: 0–6 (So–Sa) oder null. */
export function lastSlot(label, lv, now, pauseDay = null) {
  if (label !== 'hourly') return slotsAround(label, lv, now, pauseDay).filter((d) => d <= now).at(-1);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(now.getHours() / lv.every) * lv.every, lv.minute, 0);
  if (d > now) d.setHours(d.getHours() - lv.every);
  return d;
}

/** Nächster geplanter Zeitpunkt (> now) einer Stufe. */
export function nextSlot(label, lv, now, pauseDay = null) {
  if (label !== 'hourly') return slotsAround(label, lv, now, pauseDay).find((d) => d > now);
  const d = lastSlot(label, lv, now, pauseDay); d.setHours(d.getHours() + lv.every);
  // Am Pausentag läuft nichts: der nächste stündliche Lauf ist dann am Folgetag kurz nach Mitternacht
  return pauseDay != null && d.getDay() === pauseDay ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, lv.minute, 0) : d;
}

/**
 * Welche Stufen sind jetzt fällig?
 * @param {Date} now
 * @param {{pauseDay:number|null, enabled:boolean, uptimeSec:number|null, last:Record<string,{ts:number, ok:boolean}>}} o
 * @returns {string[]}
 */
export function dueLevels(now, levels, { pauseDay = null, enabled = true, uptimeSec = null, last = {} } = {}) {
  if (!enabled) return [];
  if (pauseDay != null && now.getDay() === pauseDay) return [];
  if (uptimeSec != null && uptimeSec < 10 * 60) return []; // Container müssen nach dem Hochfahren erst laufen
  return LABELS.filter((label) => {
    if (!levels[label].on) return false;
    const slot = lastSlot(label, levels[label], now, pauseDay).getTime(), l = last[label];
    if (l && l.ts >= slot) return false; // für diesen Zeitpunkt schon gelaufen
    if (l && !l.ok && now.getTime() - l.ts < 15 * MIN) return false; // Fehlschlag: erst nach 15 min erneut
    return !(label === 'hourly' && now.getTime() - slot > (levels.hourly.every * 60 - 5) * MIN); // stündlich nur im laufenden Slot
  });
}

/** Ab welchem Alter (ms) des neuesten Snapshots etwas nicht stimmt. Der Pausentag zählt bei stündlich und täglich extra. */
export function maxAge(label, lv, pauseDay = null) {
  const pause = pauseDay != null ? 24 * 60 * MIN : 0;
  return { hourly: (lv.every ?? 1) * 60 * MIN + 30 * MIN, daily: 26 * 60 * MIN + pause, weekly: 9 * 1440 * MIN, monthly: 35 * 1440 * MIN }[label];
}

// ---- Gemeinsame Planung je Host (altes Verfahren) ----
const legacy = ['hourly', 'weekly', 'monthly'];
const each = (fn) => Object.fromEntries(legacy.map((l) => [l, fn(l)]));
/** Letzter geplanter Zeitpunkt (≤ now) je Bezeichnung. */
export function lastSlots(now, pauseDay = null, plan = null) { const lv = legacyLevels(plan); return each((l) => lastSlot(l, lv[l], now, pauseDay)); }
/** Nächste geplante Zeitpunkte für die Anzeige. */
export function nextSlots(now, pauseDay = null, plan = null) { const lv = legacyLevels(plan); return each((l) => nextSlot(l, lv[l], now, pauseDay)); }
/** Fällige Läufe. Der Monatslauf braucht force, sonst blockt das Datumsfenster im Wrapper. */
export function dueSnapshots(now, { plan = null, ...o } = {}) { return dueLevels(now, legacyLevels(plan), o).map((label) => ({ label, force: label === 'monthly' })); }
