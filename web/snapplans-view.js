// Snapshot-Pläne: Pläne ansehen und bearbeiten, Gästen einen Plan geben (einzeln oder mehreren zugleich),
// Snapshots von Stufen löschen, die nicht mehr im Plan eines Gastes stehen.
import { h, ctx, fmtDT, WD } from './dom.js';

export const LEVELS = ['hourly', 'daily', 'weekly', 'monthly'];
export const LEVEL_DE = { hourly: 'stündlich', daily: 'täglich', weekly: 'wöchentlich', monthly: 'monatlich' };
const EVERY = [1, 2, 3, 4, 6, 8, 12];
const nGuests = (n) => `${n} ${n === 1 ? 'Gast' : 'Gäste'}`;
const nSnaps = (n) => `${n} ${n === 1 ? 'Snapshot' : 'Snapshots'}`;
const pad = (n) => String(n).padStart(2, '0');

/** Eine Zeile je eingeschalteter Stufe, z. B. „täglich um 03:15, 7 behalten“. */
export function describeLevels(lv) {
  return LEVELS.filter((l) => lv[l].on).map((l) => {
    const x = lv[l];
    const when = { hourly: () => (x.every === 1 ? `stündlich um :${pad(x.minute)}` : `alle ${x.every} Stunden um :${pad(x.minute)}`), daily: () => `täglich um ${x.time}`,
      weekly: () => `wöchentlich ${WD[x.day].slice(0, 2)} um ${x.time}`, monthly: () => `monatlich am ${x.day}. um ${x.time}` }[l]();
    return `${when}, ${x.keep} behalten`;
  });
}

// Auswahl und Filter liegen hier, damit sie das automatische Neuzeichnen überstehen.
const picked = new Map(); // Host -> Set der Gast-Nummern
const filter = { text: '', plan: '', tag: '', typed: 0 };

/** Dialog zum Bearbeiten der Stufen. name = null: eigener Plan eines Gastes, ohne Namensfeld. onSave wirft bei Fehlern. */
function planDialog({ title, sub, name, levels, onSave, extra = [] }) {
  ctx.setDialogOpen?.(true);
  const num = (v, lo, hi, label) => h('input', { type: 'number', min: lo, max: hi, value: v, 'aria-label': label, style: 'width:5em' });
  const time = (v, label) => h('input', { type: 'time', value: v, 'aria-label': label });
  const sel = (opts, v, label) => h('select', { 'aria-label': label }, opts.map(([val, t]) => h('option', { value: val, selected: String(val) === String(v) }, t)));
  const L = levels, on = Object.fromEntries(LEVELS.map((l) => [l, h('input', { type: 'checkbox', checked: L[l].on })]));
  const f = {
    every: sel(EVERY.map((n) => [n, n === 1 ? 'jede Stunde' : `alle ${n} Stunden`]), L.hourly.every, 'Abstand'), minute: num(L.hourly.minute, 0, 59, 'Minute'),
    dt: time(L.daily.time, 'Uhrzeit täglich'), wd: sel(WD.map((t, i) => [i, t]), L.weekly.day, 'Wochentag'), wt: time(L.weekly.time, 'Uhrzeit wöchentlich'),
    md: num(L.monthly.day, 1, 28, 'Tag im Monat'), mt: time(L.monthly.time, 'Uhrzeit monatlich'),
  };
  const keep = Object.fromEntries(LEVELS.map((l) => [l, num(L[l].keep, 1, { hourly: 99, daily: 90, weekly: 52, monthly: 36 }[l], `${LEVEL_DE[l]}: so viele behalten`)]));
  const when = { hourly: [f.every, ' zur Minute ', f.minute], daily: ['um ', f.dt], weekly: [f.wd, ' um ', f.wt], monthly: ['am Tag ', f.md, ' um ', f.mt] };
  const rows = LEVELS.map((l) => {
    const fields = h('fieldset', { class: 'plan-when' }, when[l]), kf = h('fieldset', { class: 'plan-when' }, keep[l], ' behalten');
    const upd = () => { fields.disabled = kf.disabled = !on[l].checked; };
    on[l].addEventListener('change', upd); upd();
    return h('div', { class: 'plan-level' }, h('label', {}, on[l], ` ${LEVEL_DE[l]}`), fields, kf);
  });
  const nameField = name == null ? null : h('input', { type: 'text', maxlength: 40, value: name });
  const msg = h('p', { class: 'error', role: 'alert' });
  const read = () => ({
    hourly: { on: on.hourly.checked, every: Number(f.every.value), minute: f.minute.value, keep: keep.hourly.value }, daily: { on: on.daily.checked, time: f.dt.value, keep: keep.daily.value },
    weekly: { on: on.weekly.checked, day: f.wd.value, time: f.wt.value, keep: keep.weekly.value }, monthly: { on: on.monthly.checked, day: f.md.value, time: f.mt.value, keep: keep.monthly.value },
  });
  const run = (fn, okText) => async (e) => {
    const btn = e.currentTarget; btn.disabled = true; msg.textContent = '';
    try { const text = await fn(); dlg.close(); ctx.act(async () => {}, text ?? okText); } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  };
  const dlg = h('dialog', { 'aria-label': title, onclose: () => { ctx.setDialogOpen?.(false); dlg.remove(); } },
    h('div', { class: 'dlg-head' }, h('div', {}, h('h2', {}, title), sub ? h('div', { class: 'sub' }, sub) : null), h('button', { onclick: () => dlg.close() }, 'Schließen')),
    h('div', { class: 'dlg-body' }, nameField ? h('label', { class: 'f' }, 'Name', nameField) : null, h('div', {}, rows),
      h('p', { class: 'sub' }, '„Behalten“ gilt je Gast. Ältere Snapshots derselben Stufe löscht der nächste Lauf.'), msg,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: run(() => onSave({ name: nameField?.value, levels: read() }), 'Gespeichert.') }, 'Speichern'), h('button', { onclick: () => dlg.close() }, 'Abbrechen'),
        extra.length ? h('span', { class: 'spacer' }) : null, extra.map((x) => h('button', { class: x.class, onclick: (e) => { if (!x.confirm || confirm(x.confirm)) run(x.fn, x.ok)(e); } }, x.label)))));
  document.body.append(dlg); dlg.showModal();
}

export function plansCard(b) {
  const { plans, standard } = b.snapPlans, post = (body) => ctx.api('POST', '/api/snapplans', body);
  const std = plans.find((p) => p.id === standard) ?? plans[0];
  const edit = (p) => planDialog({ title: `Plan „${p.name}“ bearbeiten`, sub: `Gilt für ${nGuests(p.guests)} auf allen Hosts.`, name: p.name, levels: p.levels,
    onSave: async ({ name, levels }) => { await post({ action: 'save', plan: { id: p.id, name, levels } }); return `Plan „${name}“ gespeichert.`; },
    extra: p.id === standard ? [] : [
      { label: 'Zum Standard machen', ok: `„${p.name}“ ist jetzt der Standard.`, confirm: `„${p.name}“ zum Standard machen?\n\nEr gilt dann für alle Gäste mit dem Tag „autosnap“, denen du keinen anderen Plan gegeben hast. Nicht gespeicherte Änderungen gehen verloren.`, fn: async () => { await post({ action: 'standard', id: p.id }); } },
      { label: 'Löschen', class: 'danger', ok: `Plan „${p.name}“ gelöscht.`, confirm: `Plan „${p.name}“ löschen?`, fn: async () => { await post({ action: 'delete', id: p.id }); } }] });
  const add = () => planDialog({ title: 'Neuer Plan', sub: 'Gäste weist du ihm danach in der Liste zu.', name: '', levels: (plans.find((p) => p.id === 'normal') ?? std).levels,
    onSave: async ({ name, levels }) => { await post({ action: 'save', plan: { name, levels } }); return `Plan „${name}“ angelegt.`; } });
  return h('section', { class: 'panel' },
    h('div', { class: 'card-title' }, h('h2', {}, 'Snapshot-Pläne'), h('span', { class: 'spacer' }), h('button', { onclick: add }, '+ Neuer Plan')),
    h('p', { class: 'sub' }, `Die Pläne gelten für alle Hosts. Gäste mit dem Tag „autosnap“ bekommen den Standard-Plan („${std.name}“), wenn du ihnen unten nichts anderes gibst.`),
    h('div', { class: 'plan-grid' }, plans.map((p) => h('article', { class: 'card ok' },
      h('div', { class: 'card-head' }, h('div', { class: 'model' }, p.name, p.id === standard ? h('span', { class: 'badge' }, 'Standard') : null), h('button', { 'aria-label': `Plan ${p.name} bearbeiten`, onclick: () => edit(p) }, 'Bearbeiten')),
      h('div', {}, describeLevels(p.levels).map((t) => h('div', {}, t))), h('div', { class: 'sub' }, nGuests(p.guests))))));
}

const leftText = (items) => `${items.map((x) => `${x.vmid} ${x.name}: ${LEVELS.filter((l) => x.snaps.some((s) => s.label === l)).map((l) => `${x.snaps.filter((s) => s.label === l).length} ${LEVEL_DE[l]}`).join(', ')}`).join('\n')}\n\nDas lässt sich nicht rückgängig machen.`;
const delLeft = (host, items) => ctx.api('POST', `/api/hosts/${host.id}/snapshots`, { action: 'leftovers-delete', items: items.map((x) => ({ vmid: x.vmid, names: x.snaps.map((s) => s.name) })) });

/** Plan zuweisen und danach fragen, ob Snapshots weg sollen, deren Stufe der neue Plan nicht mehr hat. */
async function assign(host, vmids, plan, levels) {
  const r = await ctx.api('POST', `/api/hosts/${host.id}/snapshots`, { action: 'assign', vmids, plan, levels });
  const left = r.leftovers ?? [], n = left.reduce((s, x) => s + x.snaps.length, 0);
  if (!n || !confirm(`Der Plan ist zugewiesen.\n\n${nSnaps(n)} ${n === 1 ? 'gehört' : 'gehören'} zu Stufen, die im neuen Plan nicht vorkommen. Kein Lauf räumt sie mehr weg. Jetzt löschen?\n\n${leftText(left)}`)) return `Plan zugewiesen (${nGuests(vmids.length)}).`;
  await delLeft(host, left);
  return `Plan zugewiesen (${nGuests(vmids.length)}), ${nSnaps(n)} gelöscht.`;
}

export function assignCard(host, b) {
  const { plans, standard } = b.snapPlans, std = plans.find((p) => p.id === standard) ?? plans[0];
  const sel = picked.get(host.id) ?? new Set(); picked.set(host.id, sel);
  for (const id of sel) if (!host.guests.some((g) => g.vmid === id)) sel.delete(id);
  const opts = [['standard', `Standard (${std.name})`], ...plans.map((p) => [p.id, p.name]), ['none', 'Kein Snapshot'], ['own', 'Eigener Plan …']];
  const select = (v, label, list = opts) => h('select', { 'aria-label': label }, list.map(([id, t]) => h('option', { value: id, selected: id === v }, t)));
  const apply = (vmids, plan, levels) => { let text; return ctx.act(async () => { text = await assign(host, vmids, plan, levels); sel.clear(); }).then(() => text); };
  const own = (vmids, levels, name) => planDialog({ title: `Eigener Plan für ${name}`, sub: 'Gilt nur für die ausgewählten Gäste, jeder bekommt eine eigene Kopie.', name: null, levels,
    onSave: async (r) => { const text = await assign(host, vmids, 'own', r.levels); sel.clear(); return text; } });
  const levelsOf = (g) => g.levels ?? std.levels;

  const count = h('b', {}), target = select('', 'Plan zuweisen', [['', 'Plan wählen'], ...opts]), go = h('button', { class: 'primary' }, 'Übernehmen');
  const all = h('input', { type: 'checkbox', 'aria-label': 'Alle angezeigten Gäste auswählen' });
  const newest = (g) => LEVELS.map((l) => g.snapshots[l].newest).filter(Boolean).sort((x, y) => y - x)[0];
  const rows = [...host.guests].sort((x, y) => x.vmid - y.vmid).map((g) => {
    const box = h('input', { type: 'checkbox', checked: sel.has(g.vmid), 'aria-label': `${g.name} auswählen` }), s = select(g.plan.value, `Plan für ${g.name}`, g.plan.value === 'standard' && !g.levels ? [['standard', 'Standard (hier: keiner)'], ...opts.slice(1)] : opts), last = newest(g);
    box.addEventListener('change', () => { if (box.checked) sel.add(g.vmid); else sel.delete(g.vmid); upd(); });
    s.addEventListener('change', () => { if (s.value === 'own') own([g.vmid], levelsOf(g), `${g.vmid} ${g.name}`); else apply([g.vmid], s.value); });
    const note = g.plan.value === 'own' ? [describeLevels(g.levels).join(' · '), ' ', h('button', { class: 'linkish', onclick: () => own([g.vmid], g.levels, `${g.vmid} ${g.name}`) }, 'Bearbeiten')]
      : g.plan.value === 'standard' && !g.levels ? (g.tagged ? 'VM: Der Standard gilt auf diesem Host nur für Container. Wähle einen Plan, um sie zu sichern.' : 'Ohne den Tag „autosnap“: keine Snapshots') : null;
    return { g, box, el: h('tr', {}, h('td', {}, box), h('td', {}, g.vmid), h('td', {}, h('div', { class: 'model' }, g.name), h('div', { class: 'sub' }, `${g.type === 'lxc' ? 'LXC' : 'VM'} · ${g.status === 'running' ? 'läuft' : 'aus'}`)),
      h('td', {}, s, note ? h('div', { class: 'sub' }, note) : null), h('td', {}, last ? fmtDT(new Date(last).toISOString()) : '–')) };
  });
  const shown = () => rows.filter((r) => !r.el.hidden);
  function upd() {
    count.textContent = sel.size ? `${nGuests(sel.size)} ausgewählt` : 'Nichts ausgewählt';
    go.disabled = !sel.size || !target.value;
    const v = shown(), c = v.filter((r) => r.box.checked).length; all.checked = c > 0 && c === v.length; all.indeterminate = c > 0 && c < v.length;
  }
  const none = h('p', { class: 'sub', hidden: true }, 'Kein Gast passt zum Filter.');
  function draw() {
    const t = filter.text.trim().toLowerCase();
    for (const { g, el } of rows) el.hidden = !((!t || `${g.vmid} ${g.name}`.toLowerCase().includes(t)) && (!filter.plan || (filter.plan === 'none' ? !g.levels : filter.plan === 'own' ? g.plan.value === 'own' : g.plan.key === filter.plan)) && (!filter.tag || g.tags.includes(filter.tag)));
    // Ausgeblendete Gäste gehören nicht zur Auswahl, sonst träfe „Übernehmen“ Gäste, die man nicht sieht.
    for (const r of rows) if (r.el.hidden && r.box.checked) { r.box.checked = false; sel.delete(r.g.vmid); }
    none.hidden = shown().length > 0; upd();
  }
  const tags = [...new Set(host.guests.flatMap((g) => g.tags))].sort();
  if (filter.tag && !tags.includes(filter.tag)) filter.tag = '';
  if (filter.plan && !['none', 'own'].includes(filter.plan) && !plans.some((p) => p.id === filter.plan)) filter.plan = '';
  const text = h('input', { type: 'text', placeholder: 'Name oder Nummer suchen', 'aria-label': 'Gast suchen', value: filter.text });
  text.addEventListener('input', () => { filter.text = text.value; filter.typed = Date.now(); draw(); });
  // Beim Tippen neu gezeichnet: Eingabe weiterlaufen lassen
  if (Date.now() - filter.typed < 25000) setTimeout(() => { if (text.isConnected && document.activeElement === document.body) { text.focus(); text.setSelectionRange(text.value.length, text.value.length); } }, 0);
  const fPlan = select(filter.plan, 'Nach Plan filtern', [['', 'Alle Pläne'], ...plans.map((p) => [p.id, p.name]), ['own', 'Eigener Plan'], ['none', 'Ohne Snapshots']]);
  fPlan.addEventListener('change', () => { filter.plan = fPlan.value; draw(); });
  const fTag = select(filter.tag, 'Nach Tag filtern', [['', 'Alle Tags'], ...tags.map((t) => [t, t])]);
  fTag.addEventListener('change', () => { filter.tag = fTag.value; draw(); });
  all.addEventListener('change', () => { for (const r of shown()) { r.box.checked = all.checked; if (all.checked) sel.add(r.g.vmid); else sel.delete(r.g.vmid); } upd(); });
  target.addEventListener('change', upd);
  go.addEventListener('click', () => { const ids = [...sel]; if (target.value === 'own') own(ids, levelsOf(rows.find((r) => r.g.vmid === ids[0]).g), nGuests(ids.length)); else apply(ids, target.value); });
  draw();
  return h('section', { class: 'panel no-dirty' }, h('h2', {}, `Welcher Gast auf ${host.label} hat welchen Plan?`),
    h('p', { class: 'sub' }, 'Einzeln stellst du den Plan direkt in der Zeile um. Für mehrere: anhaken, Plan wählen, übernehmen.'),
    h('div', { class: 'row' }, text, fPlan, fTag),
    h('div', { class: 'plan-bar' }, count, h('span', { class: 'spacer' }), target, go),
    h('div', { class: 'scroll' }, h('table', { class: 'plan-table' }, h('thead', {}, h('tr', {}, h('th', {}, all), ['ID', 'Gast', 'Plan', 'Letzter Snapshot'].map((t) => h('th', {}, t)))), h('tbody', {}, rows.map((r) => r.el)))), none);
}

/** Snapshots, deren Stufe nicht mehr im Plan des Gastes steht. */
export function leftoversCard(host) {
  const items = host.snapControl?.leftovers ?? [], n = items.reduce((s, x) => s + x.snaps.length, 0);
  if (!n) return null;
  const del = (list) => { const c = list.reduce((s, x) => s + x.snaps.length, 0); if (confirm(`${nSnaps(c)} auf ${host.label} endgültig löschen?\n\n${leftText(list)}`)) ctx.act(() => delLeft(host, list), `${nSnaps(c)} gelöscht.`); };
  return h('section', { class: 'panel' }, h('h2', {}, `Übrige Snapshots auf ${host.label}`),
    h('p', { class: 'sub' }, 'Diese Snapshots gehören zu Stufen, die der Plan des Gastes nicht (mehr) hat. Kein Lauf räumt sie weg, sie bleiben, bis du sie löschst. Von Hand angelegte Snapshots stehen hier nie.'),
    h('div', { class: 'scroll' }, h('table', {}, h('tbody', {}, items.map((x) => h('tr', {}, h('td', {}, x.vmid), h('td', {}, x.name),
      h('td', {}, LEVELS.map((l) => [l, x.snaps.filter((s) => s.label === l)]).filter(([, s]) => s.length).map(([l, s]) => h('div', {}, `${s.length} ${LEVEL_DE[l]}`, h('span', { class: 'sub' }, ` · neuester ${fmtDT(s.map((y) => y.ts).filter(Boolean).sort().at(-1))}`)))),
      h('td', {}, h('button', { class: 'danger', disabled: !host.reachable, 'aria-label': `Übrige Snapshots von ${x.name} löschen`, onclick: () => del([x]) }, 'Löschen'))))))),
    items.length > 1 ? h('div', { class: 'row' }, h('button', { class: 'danger', disabled: !host.reachable, onclick: () => del(items) }, `Alle ${n} löschen`)) : null);
}
