// Steuerung: fragt die Hosts ab, speichert Messwerte, wertet Testergebnisse aus und startet/bricht Tests nach Zeitplan.
import { rateKernel } from './kernel.js';
import { Orchestrator } from './orchestrator.js';
import { PowerMeters } from './power.js';
import { DEFAULT_SETTINGS, decide, canStartManual, advanceProgress, dayKey } from './schedule.js';
import { rate } from './rating.js';
import { dueSnapshots, SNAP_DEFAULTS, LABEL_DE, planOf, cleanPlan } from './snapshots.js';
import { ratePool } from './zfs.js';

const MIN = 60000;
// Nach einem unterbrochenen Test wird dieselbe Platte erst nach dieser Zeit erneut gestartet (Schutz vor Endlosschleifen).
const COOLDOWN_MS = 12 * 60 * MIN;

/** Voreinstellungen je Host-Art aus hosts.json: 'fest' (Standard), 'dauer' (immer an), 'manuell'. */
export function defaultsForHost(host) {
  const s = { ...DEFAULT_SETTINGS };
  if (host.kind === 'dauer') { s.mode = 'fest'; s.window = { from: '00:00', to: '24:00' }; }
  else if (host.kind === 'manuell') { s.mode = 'manuell'; s.dayEnd = host.dayEnd ?? '19:00'; }
  else if (host.window) s.window = host.window;
  return s;
}

export class Engine {
  constructor({ db, hosts, makeClient, now = () => new Date(), log = () => {}, sleep = null }) {
    this.db = db; this.hosts = hosts; this.makeClient = makeClient; this.now = now; this.log = log;
    // Warten zwischen zwei Blicken bei watchPower; unref, damit ein offenes Beobachten den Prozess (z. B. Tests) nicht aufhält
    this.sleep = sleep ?? ((ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
    this.clients = new Map(); this.lastDecision = new Map(); this.busy = new Set(); this.snapRunning = new Map(); this.watches = new Map();
    this.orch = new Orchestrator(this);
    this.power = new PowerMeters(this);
  }

  addHost(h) { if (this.hosts.some((x) => x.id === h.id)) throw new Error('Kennung existiert schon'); this.hosts.push(h); }
  removeHost(id) {
    const i = this.hosts.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('Host unbekannt');
    this.hosts.splice(i, 1); this.clients.delete(id); this.lastDecision.delete(id);
  }
  host(id) { const h = this.hosts.find((x) => x.id === id); if (!h) throw new Error(`Unbekannter Host: ${id}`); return h; }
  client(id) { if (!this.clients.has(id)) this.clients.set(id, this.makeClient(this.host(id))); return this.clients.get(id); }
  settings(id) { return { ...defaultsForHost(this.host(id)), ...(this.db.getHostSettings(id) ?? {}) }; }
  /** Abfragerhythmus in Minuten (einstellbar). Läuft ein Test: eng, damit das Ende zeitnah verbucht wird. */
  pollingSettings() {
    let s = {}; try { s = JSON.parse(this.db.getSetting('polling') ?? '{}'); } catch { /* Standard */ }
    const n = (v, d, lo, hi) => { const x = Number(v); return Number.isInteger(x) ? Math.max(lo, Math.min(hi, x)) : d; };
    return { idleMinutes: n(s.idleMinutes, 30, 5, 240), offlineMinutes: n(s.offlineMinutes, 30, 5, 240), runningMinutes: n(s.runningMinutes, 5, 2, 30) };
  }

  /**
   * Nach Einschalten oder Herunterfahren den Host kurz eng beobachten, bis er den erwarteten Zustand erreicht hat
   * (oder die Zeit um ist). So zeigt die Oberfläche den Wechsel nach höchstens einer Viertelminute, ohne „Jetzt abfragen“
   * und ohne auf den normalen Abfragerhythmus (bis zu Stunden) zu warten. Zwischendurch wird nur die Laufzeit gefragt;
   * erst beim Wechsel folgt eine volle Abfrage. Ein neuer Aufruf für denselben Host ersetzt den alten.
   */
  watchPower(hostId, expectUp, { everyMs = 15000, tries = expectUp ? 32 : 12 } = {}) {
    const w = { expectUp, since: this.now().getTime() };
    this.watches.set(hostId, w);
    const mine = () => this.watches.get(hostId) === w;
    w.done = (async () => {
      for (let i = 0; i < tries && mine(); i++) {
        await this.sleep(everyMs);
        if (!mine() || !this.hosts.some((x) => x.id === hostId)) break;
        if (this.busy.has(hostId)) continue; // gerade läuft eine normale Abfrage
        this.busy.add(hostId);
        try {
          const up = await this.client(hostId).uptime().then(() => true, () => false);
          if (up === expectUp) { await this.pollHost(hostId); break; }
        } catch (e) { this.log(`Beobachten ${hostId}: ${e.message}`); } finally { this.busy.delete(hostId); }
      }
      if (mine()) this.watches.delete(hostId);
    })();
    return w;
  }

  event(hostId, serial, text) { this.db.addEvent(this.now(), hostId, serial, text); this.log(`[${hostId}] ${text}`); }

  /** Eine Abfrage eines Hosts: Laufzeit, Platten, SMART, Testergebnisse, ZFS. */
  async pollHost(hostId, { force = false } = {}) {
    const now = this.now();
    const client = this.client(hostId);
    const prev = this.db.getHostState(hostId);
    let uptime;
    try { uptime = await client.uptime(); } catch (e) {
      this.db.setHostState(hostId, { lastPoll: now, reachable: false, uptimeSec: null, uptimeAt: null, pools: prev?.pools ?? [], error: e.message, gateVersion: prev?.gateVersion });
      if (prev?.reachable) this.event(hostId, null, `Host nicht mehr erreichbar (${e.message})`);
      return;
    }
    if (prev && !prev.reachable) this.event(hostId, null, 'Host ist wieder erreichbar');
    const gateVersion = await client.gateVersion().catch(() => prev?.gateVersion ?? null);
    let pools = prev?.pools ?? [];
    try {
      const list = await client.zpoolList().catch(() => ({}));
      pools = (await client.zpool()).map((p) => ratePool({ ...p, ...(list[p.name] ?? {}) }, now));
    } catch { /* ohne ZFS */ }

    let devices = [];
    try { devices = await client.listDisks(); } catch (e) { this.event(hostId, null, `Plattenliste fehlgeschlagen: ${e.message}`); }
    for (const dev of devices) {
      try {
        const disk = await client.smart(dev.device, { standby: true });
        if (disk.standby) { this.db.markStandby(dev.device, hostId); continue; }
        if (disk.unreadable || !disk.serial) { this.event(hostId, null, `${dev.device}: SMART nicht lesbar`); continue; }
        this.db.upsertDisk(hostId, disk, now, true);
        await this.reconcile(hostId, disk, now);
        const last = this.db.lastSampleTs(disk.serial);
        if (!last || now - last >= 50 * MIN) {
          const base = this.db.baseline(disk.serial, now);
          const r = rate(disk, { baseline: base, crcBaseline: this.db.crcBaseline(disk.serial, now), longHintDays: this.settings(hostId).longHintDays });
          this.db.addSample(disk.serial, now, {
            hours: disk.hours, temp: disk.temperature, wearUsed: disk.wearUsed, reallocated: disk.ata?.reallocated, crc: disk.ata?.crc,
            reportedUncorrect: disk.ata?.reportedUncorrect, mediaErrors: disk.nvme?.mediaErrors, level: r.level,
          });
        }
      } catch (e) { this.event(hostId, null, `${dev.device}: ${e.message}`); }
    }
    this.db.setHostState(hostId, { lastPoll: now, reachable: true, uptimeSec: uptime, uptimeAt: now, pools, error: null, gateVersion });
    if ((gateVersion ?? 1) >= 6) {
      try { this.db.setSetting(`rights:${hostId}`, JSON.stringify(await client.rights())); } catch (e) { this.log(`[${hostId}] Rechte: ${e.message}`); }
    }
    if ((gateVersion ?? 1) >= 13) {
      // Bestandsaufnahme Stromsparen: höchstens stündlich (C-States ändern sich langsam), auf Knopfdruck sofort
      const last = Number(this.db.getSetting(`energy_poll:${hostId}`) ?? 0);
      if (force || now.getTime() - last >= 55 * MIN) {
        try { this.db.setSetting(`energy:${hostId}`, JSON.stringify({ ...(await client.energy()), ts: now.getTime() })); this.db.setSetting(`energy_poll:${hostId}`, String(now.getTime())); } catch (e) { this.log(`[${hostId}] Energie: ${e.message}`); }
      }
    }
    if ((gateVersion ?? 1) >= 5) {
      try { this.db.setSetting(`kernel:${hostId}`, JSON.stringify(await client.kernelLog())); } catch (e) { this.log(`[${hostId}] Kernel-Meldungen: ${e.message}`); }
    }
    if ((gateVersion ?? 1) >= 4) await this.pollBackups(hostId, client, now, force);
    try { await this.notifier?.evaluateHost(hostId); } catch (e) { this.log(`Benachrichtigung fehlgeschlagen: ${e.message}`); }
  }

  /** Befunde zu SATA/NVMe-Verbindungsfehlern laut Kernel-Meldungen (leer ohne Prüfskript ab Version 5). */
  linkFindings(hostId) {
    let k = null; try { k = JSON.parse(this.db.getSetting(`kernel:${hostId}`) ?? 'null'); } catch { /* leer */ }
    return rateKernel(k);
  }

  /** Gäste, Snapshots, vzdump-Läufe und Zustand der Snapshot-Skripte lesen. Höchstens einmal pro Stunde, außer auf Knopfdruck. */
  async pollBackups(hostId, client, now, force = false) {
    const key = `backups_poll:${hostId}`;
    const last = Number(this.db.getSetting(key) ?? 0);
    if (!force && now.getTime() - last < 55 * MIN) return;
    this.db.setSetting(key, now.getTime());
    const step = async (name, fn) => { try { return await fn(); } catch (e) { this.log(`[${hostId}] ${name}: ${e.message}`); return null; } };
    const guests = await step('Gäste', () => client.guests());
    if (guests) this.db.replaceGuests(hostId, guests, now);
    if (guests?.length) { const sn = await step('Snapshots', () => client.snapshots()); if (sn) this.db.replaceSnaps(hostId, sn, now); }
    if ((this.db.getHostState(hostId)?.gateVersion ?? 1) >= 15) await this.readOrphans(hostId, client);
    const as = await step('Snapshot-Skripte', () => client.autosnap());
    if (as) this.db.setAutosnap(hostId, as, now);
    const tasks = await step('Backup-Aufgaben', () => client.backupTasks());
    if (tasks) {
      for (const t of tasks) this.db.upsertTask(hostId, t);
      for (const { upid } of this.db.unparsedTasks(hostId, 10)) {
        const r = await step('Backup-Protokoll', () => client.backupTaskLog(upid));
        if (r) this.db.setTaskResult(upid, r.job, r.guests);
      }
    }
  }

  // ---- Verwaiste Snapshots (Platten, deren Gast es nicht mehr gibt) ----
  orphansOf(hostId) { try { return JSON.parse(this.db.getSetting(`orphans:${hostId}`) ?? 'null'); } catch { return null; } }
  /** Liste neu lesen und merken. Ein Fehler wird mitgemerkt, damit die Oberfläche nicht „keine gefunden“ zeigt. */
  async readOrphans(hostId, client = this.client(hostId)) {
    let r;
    try { r = { volumes: await client.orphans(), error: null }; } catch (e) { this.log(`[${hostId}] Verwaiste Snapshots: ${e.message}`); r = { volumes: [], error: e.message }; }
    this.db.setSetting(`orphans:${hostId}`, JSON.stringify({ ...r, ts: this.now().getTime() }));
    return r;
  }
  /** Ausgewählte verwaiste Snapshots löschen. items: [{ dataset, snaps: [Name …] }], nur was in der zuletzt gelesenen Liste steht. */
  async deleteOrphans(hostId, items) {
    if (!this.hostRights(hostId).includes('snapshots-loeschen')) throw new Error('Für diesen Host ist das Recht „Verwaiste Snapshots löschen“ nicht freigegeben. Im Reiter „Hosts einrichten“ bei „Skript aktualisieren“ freigeben.');
    const known = new Map((this.orphansOf(hostId)?.volumes ?? []).map((v) => [v.dataset, v]));
    if (!Array.isArray(items) || !items.length) throw new Error('Nichts ausgewählt');
    const jobs = items.map((it) => {
      const vol = known.get(it?.dataset), names = [...new Set(Array.isArray(it?.snaps) ? it.snaps : [])];
      if (!vol || !names.length || !names.every((n) => vol.snaps.some((s) => s.name === n))) throw new Error('Die Liste hat sich geändert. Bitte neu suchen und noch einmal auswählen.');
      return { vol, names };
    });
    const errors = []; let deleted = 0;
    for (const { vol, names } of jobs) {
      let done = 0;
      try {
        for (let i = 0; i < names.length; i += 50) { const part = names.slice(i, i + 50); await this.client(hostId).deleteOrphans(vol.dataset, part); done += part.length; }
      } catch (e) { errors.push(`${vol.dataset}: ${e.message}`); }
      if (done) this.event(hostId, null, `${done} ${done === 1 ? 'verwaister Snapshot' : 'verwaiste Snapshots'} von ${vol.dataset} gelöscht (Gast ${vol.vmid} gibt es nicht mehr)`);
      deleted += done;
    }
    await this.readOrphans(hostId);
    if (errors.length) throw new Error(`${deleted} gelöscht, nicht gelöscht: ${errors.join(' · ')}`);
    return deleted;
  }

  /** Übrig gebliebene Platte eines gelöschten Gastes samt Snapshots löschen. vmid muss zur Platte passen (Bestätigung aus der Oberfläche). */
  async deleteOrphanDisk(hostId, dataset, vmid) {
    if (!this.hostRights(hostId).includes('platten-loeschen')) throw new Error('Für diesen Host ist das Recht „Übrig gebliebene Platten löschen“ nicht freigegeben. Im Reiter „Hosts einrichten“ bei „Skript aktualisieren“ freigeben.');
    const vol = (this.orphansOf(hostId)?.volumes ?? []).find((v) => v.dataset === dataset);
    if (!vol) throw new Error('Die Liste hat sich geändert. Bitte neu suchen und noch einmal auswählen.');
    if (vmid !== vol.vmid) throw new Error('Die Nummer zur Bestätigung stimmt nicht. Es wurde nichts gelöscht.');
    try {
      await this.client(hostId).deleteOrphanDisk(dataset);
      this.event(hostId, null, `Übrig gebliebene Platte ${dataset} samt Snapshots gelöscht (Gast ${vol.vmid} gibt es nicht mehr)`);
    } finally { await this.readOrphans(hostId); }
  }

  /** Läuft ein von uns gestarteter Test nicht mehr? Dann Ergebnis aus dem Testprotokoll lesen und verbuchen. */
  async reconcile(hostId, disk, now) {
    for (const run of this.db.runningRuns(hostId).filter((r) => r.serial === disk.serial)) {
      if (disk.selftest.running) continue;
      const want = { short: 'short', long: 'extended', select: 'selective' }[run.kind];
      const entry = disk.selftest.log.find((e) => e.kind === want && e.hours != null && e.hours >= (run.hours_at_start ?? 0));
      let result = entry?.result;
      let note = entry?.text ?? null;
      if (!entry) {
        if (now - run.started < 5 * MIN) continue; // Eintrag erscheint evtl. erst gleich
        result = 'interrupted'; note = 'Kein Ergebnis im Testprotokoll (Neustart?)';
      }
      this.db.finishRun(run.id, result, now, note);
      const label = { short: 'Kurztest', long: 'Langtest', select: 'Langtest-Abschnitt' }[run.kind];
      const name = `${disk.model} (${disk.device})`;
      if (result === 'interrupted') { this.event(hostId, disk.serial, `${label} ${name} wurde unterbrochen und wird wiederholt.`); continue; }
      this.event(hostId, disk.serial, `${label} ${name}: ${result === 'ok' ? 'ohne Fehler beendet' : `FEHLER – ${note}`}`);
      if (result === 'failed') this.notifier?.testFailed({ hostId, runId: run.id, disk, note, kind: run.kind }).catch(() => {});
      if (run.kind === 'short') this.db.setLastOk(disk.serial, 'short', now);
      else if (run.kind === 'long' || result === 'failed') { this.db.setLastOk(disk.serial, 'long', now); this.db.clearProgress(disk.serial); this.db.markCompletesLong(run.id); }
      else {
        const minutes = (now - run.started) / MIN;
        const adv = advanceProgress(this.db.getProgress(disk.serial), { from: run.lba_from, to: run.lba_to }, disk.totalLba, minutes);
        if (adv.done) { this.db.setLastOk(disk.serial, 'long', now); this.db.clearProgress(disk.serial); this.db.markCompletesLong(run.id); this.event(hostId, disk.serial, `Langtest ${name} ist komplett abgeschlossen.`); }
        else this.db.setProgress(disk.serial, { ...adv.progress, started: this.db.getProgress(disk.serial)?.started ?? new Date(run.started) });
        if (adv.progress?.lbaPerMin) this.db.setLbaPerMin(disk.serial, adv.progress.lbaPerMin);
      }
    }
  }

  buildState(hostId, now = this.now()) {
    const hs = this.db.getHostState(hostId);
    const reachable = !!hs?.reachable;
    const uptimeSec = reachable && hs.uptimeSec != null ? hs.uptimeSec + (now - hs.uptimeAt) / 1000 : null;
    const running = new Map(this.db.runningRuns(hostId).map((r) => [r.serial, r]));
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const runs = this.db.runsSince(hostId, today);
    const ap = this.db.getApproval(hostId);
    const disks = this.db.disksOfHost(hostId).map((d) => {
      const run = running.get(d.serial);
      const lastRun = this.db.runsOfDisk(d.serial, 1)[0];
      const cooldown = !!lastRun && lastRun.result === 'interrupted' && lastRun.ended != null && now - lastRun.ended < COOLDOWN_MS;
      return {
        serial: d.serial, device: d.device, kind: d.kind, paused: !!d.paused, cooldown,
        pollingShort: d.polling_short, pollingExtended: d.polling_extended, selective: !!d.selective, totalLba: d.total_lba,
        lastShortOk: d.last_short_ok ? new Date(d.last_short_ok) : null, lastLongOk: d.last_long_ok ? new Date(d.last_long_ok) : null,
        longProgress: this.db.getProgress(d.serial), lbaPerMin: d.lba_per_min,
        running: run ? { type: run.kind } : (d.selftest_running ? { type: 'extern' } : null),
      };
    });
    return {
      reachable, uptimeSec, zfsBusy: (hs?.pools ?? []).some((p) => p.busy), backupBusy: this.orch.isBusy(hostId), disks,
      todayRuns: { short: runs.some((r) => r.kind === 'short'), long: runs.some((r) => r.kind === 'long' || r.kind === 'select') },
      approval: { skipDate: ap.skipDate ?? null, snoozeUntil: ap.snoozeUntil ?? null, goNow: !!ap.goAt && dayKey(ap.goAt) === dayKey(now) },
    };
  }

  /** Einmal pro Minute: Abfragen, wenn nötig, und nach Zeitplan handeln. */
  async tick() {
    // Strommessung zuerst: schnell (höchstens 5 s je Steckdose, parallel) und unabhängig von langen Host-Abfragen
    try { await this.power.tick(); } catch (e) { this.log(`Strommessung: ${e.message}`); }
    for (const host of this.hosts) {
      if (this.busy.has(host.id)) continue;
      this.busy.add(host.id);
      try { await this.tickHost(host.id); } catch (e) { this.log(`Fehler bei ${host.id}: ${e.stack ?? e.message}`); } finally { this.busy.delete(host.id); }
    }
    try { await this.orch.tick(); } catch (e) { this.log(`Backup-Steuerung: ${e.stack ?? e.message}`); }
  }

  async tickHost(hostId) {
    const now = this.now();
    const s = this.settings(hostId);
    let hs = this.db.getHostState(hostId);
    let state = this.buildState(hostId, now);
    const pl = this.pollingSettings();
    const interval = state.disks.some((d) => d.running) ? pl.runningMinutes : !hs?.reachable ? pl.offlineMinutes : pl.idleMinutes;
    if (!hs?.lastPoll || now - hs.lastPoll >= interval * MIN) { await this.pollHost(hostId); hs = this.db.getHostState(hostId); state = this.buildState(hostId, now); }
    let dec = decide(now, s, state);
    if (dec.action !== 'none' && now - hs.lastPoll > 3 * MIN) { await this.pollHost(hostId); state = this.buildState(hostId, now); dec = decide(now, s, state); }
    this.lastDecision.set(hostId, dec);
    if (dec.action === 'start') await this.startNow(hostId, dec.serial, dec.test, 'plan');
    else if (dec.action === 'abort') await this.abortNow(hostId, dec.serial, dec.reason);
    await this.tickSnapshots(hostId);
  }

  // ---- Snapshots, die das Tool auslöst (statt Cron auf dem Host) ----
  hostRights(hostId) { try { return JSON.parse(this.db.getSetting(`rights:${hostId}`) ?? '[]'); } catch { return []; } }
  snapCtl(hostId) { try { return { ...SNAP_DEFAULTS, ...JSON.parse(this.db.getSetting(`snapctl:${hostId}`) ?? '{}') }; } catch { return { ...SNAP_DEFAULTS }; } }
  snapLast(hostId) { try { return JSON.parse(this.db.getSetting(`snaplast:${hostId}`) ?? '{}'); } catch { return {}; } }
  snapGuard(hostId) { if (!this.hostRights(hostId).includes('snapshots')) throw new Error('Für diesen Host ist das Recht „Snapshots auslösen“ nicht freigegeben. Im Reiter „Hosts einrichten“ bei „Skript aktualisieren“ freigeben.'); }

  /** Läuft im Minutentakt: fällige Snapshot-Läufe auslösen, wenn das Tool für diesen Host zuständig ist. */
  async tickSnapshots(hostId) {
    if (this.snapCtl(hostId).mode !== 'tool' || !this.hostRights(hostId).includes('snapshots')) return;
    const hs = this.db.getHostState(hostId);
    if (!hs?.reachable) return;
    const as = this.db.getAutosnap(hostId);
    const now = this.now();
    const uptimeSec = hs.uptimeSec != null && hs.uptimeAt ? hs.uptimeSec + (now - hs.uptimeAt) / 1000 : null;
    const due = dueSnapshots(now, { pauseDay: as?.pauseDay ?? null, enabled: !as || !as.known || as.enabled, uptimeSec, last: this.snapLast(hostId), plan: this.snapCtl(hostId).plan });
    for (const { label, force } of due) await this.runSnapshot(hostId, label, { force });
  }

  /** Einen Snapshot-Lauf ausführen und das Ergebnis merken. */
  async runSnapshot(hostId, label, { force = false, manual = false } = {}) {
    this.snapGuard(hostId);
    const now = this.now();
    this.snapRunning.set(hostId, { label, since: now.getTime(), manual });
    let r;
    try { r = await this.client(hostId).snapRun(label, { force }); } finally { this.snapRunning.delete(hostId); }
    const last = this.snapLast(hostId);
    last[label] = { ts: now.getTime(), ok: r.ok, text: r.text.slice(-200) };
    this.db.setSetting(`snaplast:${hostId}`, JSON.stringify(last));
    this.event(hostId, null, r.ok ? `Snapshots (${LABEL_DE[label]}) ausgelöst${manual ? ' – von Hand' : ''}` : `Snapshots (${LABEL_DE[label]}) fehlgeschlagen: ${r.text || `Code ${r.code}`}`);
    return r;
  }

  /** Das Tool übernimmt die Auslösung: erst Cron auf dem Host aus, dann umschalten. Rückwärts: erst umschalten, dann Cron an. */
  async setSnapMode(hostId, mode) {
    if (!['tool', 'cron'].includes(mode)) throw new Error('Ungültiger Modus');
    this.snapGuard(hostId);
    const c = this.client(hostId);
    if (mode === 'tool') {
      const st = await c.snapCron('off');
      if (/cron:\s*an\b/.test(st)) throw new Error('Der Cron auf dem Host ließ sich nicht ausschalten (/etc/cron.d/proxmox-autosnap ist noch aktiv).');
      this.db.setSetting(`snapctl:${hostId}`, JSON.stringify({ ...this.snapCtl(hostId), mode }));
    } else { this.db.setSetting(`snapctl:${hostId}`, JSON.stringify({ ...this.snapCtl(hostId), mode })); await c.snapCron('on'); }
    await this.pollBackups(hostId, c, this.now(), true).catch(() => {});
    this.event(hostId, null, mode === 'tool' ? 'Snapshots: das Tool löst jetzt aus, der Cron auf dem Host ist aus' : 'Snapshots: zurück auf Cron auf dem Host');
  }
  /**
   * Planung ändern. Zeitpunkte gelten im Tool. Aufbewahrung und Pausentag stehen auf dem Host (verwalteter Wrapper v2), dafür muss der Wrapper installiert sein.
   * @param {{plan?:object, keep?:{hourly:number,weekly:number,monthly:number}, pauseDay?:number|null}} o pauseDay: 0–6 (So–Sa) oder null (keiner)
   */
  async setSnapPlan(hostId, { plan, keep, pauseDay }) {
    this.snapGuard(hostId);
    const as = this.db.getAutosnap(hostId);
    const next = cleanPlan({ ...planOf(this.snapCtl(hostId).plan), ...(plan ?? {}) });
    if (keep || pauseDay !== undefined) {
      if (!as?.managed) throw new Error('Aufbewahrung und Pausentag lassen sich erst ändern, wenn auf dem Host der verwaltete Wrapper installiert ist (Skript aktualisieren mit Haken „Snapshots auslösen erlauben“).');
      const k = { hourly: as.keep.hourly, weekly: as.keep.weekly, monthly: as.keep.monthly, ...(keep ?? {}) };
      const num = (v, lo, hi, name) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name}: erlaubt sind ${lo} bis ${hi}`); return n; };
      const pd = pauseDay === undefined ? (as.pauseDay == null ? 0 : as.pauseDay || 7) : (pauseDay === null ? 0 : num(pauseDay, 0, 6, 'Pausentag') || 7);
      await this.client(hostId).snapConf({ keepHourly: num(k.hourly, 1, 99, 'Aufbewahrung stündlich'), keepWeekly: num(k.weekly, 1, 52, 'Aufbewahrung wöchentlich'), keepMonthly: num(k.monthly, 1, 36, 'Aufbewahrung monatlich'), pauseDay: pd, monthlyDay: next.monthlyDay });
    } else if (as?.managed && as.monthlyDay !== next.monthlyDay) {
      await this.client(hostId).snapConf({ keepHourly: as.keep.hourly, keepWeekly: as.keep.weekly, keepMonthly: as.keep.monthly, pauseDay: as.pauseDay == null ? 0 : as.pauseDay || 7, monthlyDay: next.monthlyDay });
    }
    this.db.setSetting(`snapctl:${hostId}`, JSON.stringify({ ...this.snapCtl(hostId), plan: next }));
    this.event(hostId, null, 'Snapshot-Planung geändert');
    await this.pollBackups(hostId, this.client(hostId), this.now(), true).catch(() => {});
  }
  async snapDryRun(hostId, label) { this.snapGuard(hostId); return this.client(hostId).snapDryRun(label); }
  /** Stromsparen: Aktionen über das Prüfskript (Recht „energie“). Danach wird die Bestandsaufnahme neu gelesen. */
  async energyAction(hostId, action, arg) {
    if (!this.hostRights(hostId).includes('energie')) throw new Error('Für diesen Host ist das Recht „Energie“ nicht freigegeben. Im Reiter „Hosts einrichten“ bei „Skript aktualisieren“ freigeben.');
    const c = this.client(hostId);
    let out = '';
    if (action === 'apply') out = await c.aspmApply();
    else if (action === 'off') { if (!/^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/.test(String(arg))) throw new Error('Ungültige Geräteadresse'); out = await c.aspmOff(arg); }
    else if (action === 'boot') out = await c.aspmBoot(!!arg);
    else if (action === 'exclude') {
      if (!Array.isArray(arg) || arg.length > 64 || arg.some((x) => !/^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/.test(String(x)))) throw new Error('Ungültige Ausnahmeliste');
      await c.aspmExclude(arg);
    } else throw new Error('Unbekannte Aktion');
    const text = { apply: 'ASPM eingeschaltet', off: `ASPM für ${arg} ausgeschaltet`, boot: arg ? 'ASPM wird bei jedem Start eingeschaltet' : 'ASPM wird beim Start nicht mehr eingeschaltet', exclude: `ASPM-Ausnahmen gespeichert (${arg?.length ?? 0})` }[action];
    this.event(hostId, null, `Energie: ${text}`);
    try { this.db.setSetting(`energy:${hostId}`, JSON.stringify({ ...(await c.energy()), ts: this.now().getTime() })); } catch (e) { this.log(`[${hostId}] Energie: ${e.message}`); }
    return out;
  }
  /** ZFS-Scrub eines Pools starten oder abbrechen. Danach wird nur der Pool-Zustand neu gelesen (ohne SMART), damit die Anzeige sofort stimmt. */
  async scrubAction(hostId, pool, action) {
    if (!['start', 'stop'].includes(action)) throw new Error('Unbekannte Aktion');
    const hs = this.db.getHostState(hostId);
    if (!hs?.reachable) throw new Error('Der Host ist nicht erreichbar.');
    if (!(hs.pools ?? []).some((p) => p.name === pool)) throw new Error('Pool unbekannt');
    const c = this.client(hostId);
    await c.scrub(pool, action);
    this.event(hostId, null, action === 'start' ? `Scrub auf Pool ${pool} von Hand gestartet` : `Scrub auf Pool ${pool} von Hand abgebrochen`);
    try {
      const now = this.now(), list = await c.zpoolList().catch(() => ({}));
      const pools = (await c.zpool()).map((p) => ratePool({ ...p, ...(list[p.name] ?? {}) }, now));
      this.db.setHostState(hostId, { ...this.db.getHostState(hostId), pools });
    } catch (e) { this.log(`[${hostId}] Pools nach Scrub: ${e.message}`); }
  }
  async setSnapSwitch(hostId, on) { this.snapGuard(hostId); await this.client(hostId).snapSwitch(on); this.event(hostId, null, `Snapshots ${on ? 'eingeschaltet' : 'ausgeschaltet'}`); this.pollBackups(hostId, this.client(hostId), this.now(), true).catch(() => {}); }

  async startNow(hostId, serial, plan, origin) {
    const now = this.now();
    const d = this.db.getDisk(serial);
    await this.client(hostId).startTest(d.device, plan);
    const kind = plan.test;
    const hours = (JSON.parse(d.last_raw ?? '{}').hours) ?? null;
    this.db.addRun({ serial, hostId, kind, started: now, from: plan.from, to: plan.to, hoursAtStart: hours, origin, plannedMinutes: plan.minutes ?? null });
    if (kind === 'select' && !this.db.getProgress(serial)) this.db.setProgress(serial, { nextLba: plan.from, totalLba: d.total_lba, lbaPerMin: null, segments: 0, started: now });
    const label = { short: 'Kurztest', long: 'Langtest', select: 'Langtest-Abschnitt' }[kind];
    this.event(hostId, serial, `${label} gestartet auf ${d.model} (${d.device})${origin === 'manual' ? ' – von Hand' : ''}${plan.minutes ? `, geplant ca. ${plan.minutes} min` : ''}`);
  }

  async abortNow(hostId, serial, reason) {
    const now = this.now();
    const d = this.db.getDisk(serial);
    await this.client(hostId).abortTest(d.device);
    for (const r of this.db.runningRuns(hostId).filter((x) => x.serial === serial)) this.db.finishRun(r.id, 'interrupted', now, `Abgebrochen: ${reason}`);
    this.event(hostId, serial, `Test auf ${d.model} (${d.device}) abgebrochen: ${reason}. Wird im nächsten Fenster wiederholt.`);
  }

  // ---- Aktionen aus der Oberfläche ----
  async startManual(hostId, serial, type) {
    await this.pollHost(hostId);
    const state = this.buildState(hostId);
    const chk = canStartManual(this.now(), this.settings(hostId), state, serial, type);
    if (!chk.ok) return chk;
    await this.startNow(hostId, serial, chk.test, 'manual');
    return { ok: true };
  }
  async abortManual(hostId, serial) { await this.abortNow(hostId, serial, 'von Hand'); return { ok: true }; }

  setApproval(hostId, action) {
    const now = this.now();
    const cur = this.db.getApproval(hostId);
    if (action === 'now') this.db.setApproval(hostId, { ...cur, goAt: now, skipDate: null, snoozeUntil: null });
    else if (action === 'skip') this.db.setApproval(hostId, { ...cur, skipDate: dayKey(now), goAt: null });
    else if (action === 'snooze') this.db.setApproval(hostId, { ...cur, snoozeUntil: new Date(now.getTime() + 60 * MIN) });
    else if (action === 'clear') this.db.setApproval(hostId, {});
    else throw new Error('Unbekannte Aktion');
  }
}
