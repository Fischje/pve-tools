// Spricht über einen Transport mit dem Gate-Skript des Hosts und liefert normalisierte Daten.
import { normalize } from './smart.js';
import { parseZpoolStatus, parseZpoolList } from './zfs.js';
import { parseKernelLog } from './kernel.js';
import { parseNetinfo } from './wol.js';
import { parseEnergy } from './energy.js';
import { parseGuests, parseSnapshots, parseTasks, parseVzdumpLog, parseAutosnap, parseOrphans } from './backups.js';

export class HostClient {
  constructor(transport) { this.t = transport; }

  async uptime() {
    const r = await this.t.run('uptime', 15000);
    const v = parseFloat(r.stdout);
    if (r.code !== 0 || !Number.isFinite(v)) throw new Error(r.stderr.trim() || 'Host nicht erreichbar');
    return v;
  }

  /** Version des Prüfskripts auf dem Host. Ältere Skripte kennen den Befehl nicht: dann Version 1. */
  async gateVersion() {
    const r = await this.t.run('version', 15000);
    const v = Number.parseInt(r.stdout, 10);
    return r.code === 0 && Number.isInteger(v) ? v : 1;
  }

  async listDisks() {
    const r = await this.t.run('list', 15000);
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'lsblk fehlgeschlagen');
    const j = JSON.parse(r.stdout);
    return (j.blockdevices ?? []).filter((d) => d.type === 'disk' && /^(sd[a-z]+|nvme\d+n\d+)$/.test(d.name))
      .map((d) => ({ device: `/dev/${d.name}`, model: d.model, serial: d.serial, size: Number(d.size), rota: d.rota === true || d.rota === '1' || d.rota === 1, tran: d.tran }));
  }

  /** Liest SMART. `standby: true` weckt schlafende Platten nicht. */
  async smart(device, { standby = true } = {}) {
    const r = await this.t.run(`smart ${device}${standby ? ' standby' : ''}`, 90000);
    let json;
    try { json = JSON.parse(r.stdout); } catch { throw new Error(r.stderr.trim() || `smartctl lieferte kein JSON für ${device}`); }
    return normalize(json, { device });
  }

  async zpool() {
    const r = await this.t.run('zpool', 30000);
    return r.code === 0 ? parseZpoolStatus(r.stdout) : [];
  }

  /** Größe/Füllstand der Pools. Ältere Hosts kennen den Befehl nicht: dann leer (Hosts über „Neu einrichten“ aktualisieren). */
  async zpoolList() {
    const r = await this.t.run('zpoollist', 30000);
    return r.code === 0 ? parseZpoolList(r.stdout) : {};
  }

  /** ZFS-Scrub eines Pools starten ('start') oder abbrechen ('stop'). Braucht Prüfskript ab Version 14. */
  async scrub(pool, action) {
    const r = await this.t.run(`scrub ${pool} ${action}`, 60000);
    if (r.code === 0) return;
    const err = r.stderr.trim();
    if (/unbekannter Befehl/.test(err)) throw new Error('Das Prüfskript auf dem Host kennt den Scrub noch nicht. Im Reiter „Hosts einrichten“ bei diesem Host „Skript aktualisieren“.');
    if (/currently scrubbing/i.test(err)) throw new Error(`Auf ${pool} läuft schon ein Scrub.`);
    if (/currently resilvering/i.test(err)) throw new Error(`Auf ${pool} läuft gerade ein Resilver. Ein Scrub geht erst danach.`);
    if (/no active scrub/i.test(err)) throw new Error(`Auf ${pool} läuft kein Scrub.`);
    throw new Error(err || r.stdout.trim().slice(0, 300) || 'Scrub-Befehl fehlgeschlagen');
  }

  // ---- Backups und Snapshots (nur lesend, braucht Prüfskript ab Version 4)
  async guests() { const r = await this.t.run('guests', 60000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Gäste nicht lesbar'); return parseGuests(r.stdout); }
  async snapshots() { const r = await this.t.run('snapshots', 240000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Snapshots nicht lesbar'); return parseSnapshots(r.stdout); }
  async backupTasks() { const r = await this.t.run('tasks', 60000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Aufgaben nicht lesbar'); return parseTasks(r.stdout); }
  async backupTaskLog(upid) { const r = await this.t.run(`tasklog ${upid}`, 120000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Protokoll nicht lesbar'); return parseVzdumpLog(r.stdout); }
  async autosnap() { const r = await this.t.run('autosnap', 30000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Snapshot-Zustand nicht lesbar'); return parseAutosnap(r.stdout); }
  /** Snapshots von Platten, deren Gast es nicht mehr gibt (Prüfskript ab Version 15). */
  async orphans() { const r = await this.t.run('verwaiste-snapshots', 120000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Verwaiste Snapshots nicht lesbar'); return parseOrphans(r.stdout); }
  /** Höchstens 50 Snapshots einer Platte löschen. Ob sie wirklich verwaist ist, prüft das Prüfskript selbst noch einmal. */
  async deleteOrphans(dataset, names) { const r = await this.t.run(`verwaist-loeschen ${dataset}@${names.join(',')}`, 10 * 60000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Löschen fehlgeschlagen'); }
  /** Übrig gebliebene Platte samt Snapshots löschen (Prüfskript ab Version 16, prüft selbst noch einmal). */
  async deleteOrphanDisk(dataset) { const r = await this.t.run(`platte-loeschen ${dataset}`, 10 * 60000);
    if (r.code === 0) return;
    const err = r.stderr.trim(), why = [...err.matchAll(/^grund: (.+)$/gm)].map((m) => m[1]).filter((x) => x !== 'unbekannt');
    if (/^belegt: /m.test(err)) throw new Error(`Die Platte ${dataset} wird noch benutzt, es wurde nichts gelöscht. Grund: ${why.join('; ')}.`);
    // Hier lief zfs destroy -r schon: Snapshots können weg sein, obwohl die Platte noch da ist.
    if (/dataset is busy/.test(err)) throw new Error(`Die Platte ${dataset} ist noch belegt und wurde nicht gelöscht (ihre Snapshots möglicherweise schon). ${why.length ? `Grund: ${why.join('; ')}.` : /^grund: /m.test(err) ? 'Was sie belegt, ließ sich nicht feststellen.' : 'Den Grund nennt das Tool, wenn du im Reiter „Hosts einrichten“ bei diesem Host „Skript aktualisieren“ wählst.'}`);
    throw new Error(err || 'Löschen fehlgeschlagen');
  }

  /** Freigegebene Rechtegruppen dieses Hosts (Prüfskript ab Version 6). */
  async rights() { const r = await this.t.run('rechte', 15000); return r.code === 0 ? r.stdout.split('\n').map((x) => x.trim()).filter(Boolean) : []; }
  /** Snapshot-Lauf mit dem vorhandenen autosnap-Skript. Gibt Ausgabe und Rückgabecode zurück, wirft nicht bei Fehlercode. */
  async snapRun(label, { force = false } = {}) {
    const r = await this.t.run(`snap-run ${label}${force ? ' force' : ''}`, 15 * 60000);
    return { ok: r.code === 0, code: r.code, text: `${r.stdout}${r.stderr}`.trim().slice(-600) };
  }
  /** Lauf eines Plans für bestimmte Gäste (Prüfskript ab Version 19, Wrapper v3). Höchstens 64 Gäste je Aufruf. */
  async snapPlan(label, keep, ids) {
    let out = { ok: true, code: 0, text: '' };
    for (let i = 0; i < ids.length; i += 64) {
      const r = await this.t.run(`snap-plan ${label} ${keep} ${ids.slice(i, i + 64).join(',')}`, 15 * 60000);
      const text = `${r.stdout}${r.stderr}`.trim().slice(-600);
      if (r.code !== 0) return { ok: false, code: r.code, text };
      out = { ...out, text };
    }
    return out;
  }
  /** Snapshots eines Gastes löschen. Das Prüfskript nimmt nur Namen von autosnap an. */
  async snapDelete(type, vmid, names) {
    for (let i = 0; i < names.length; i += 50) {
      const r = await this.t.run(`snap-loeschen ${type} ${vmid} ${names.slice(i, i + 50).join(',')}`, 15 * 60000);
      if (r.code !== 0) throw new Error(r.stderr.trim().slice(-300) || 'Löschen fehlgeschlagen');
    }
  }
  async snapSwitch(on) { const r = await this.t.run(`snap-switch ${on ? 'on' : 'off'}`, 20000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Schalter nicht gesetzt'); }
  /** Aufbewahrung und Pausentag in /etc/autosnap.conf schreiben (verwalteter Wrapper). pauseDay: 0 = keiner, 1–7 = Mo–So. */
  async snapConf({ keepHourly, keepWeekly, keepMonthly, pauseDay, monthlyDay }) {
    const r = await this.t.run(`snap-conf ${keepHourly} ${keepWeekly} ${keepMonthly} ${pauseDay} ${monthlyDay}`, 20000);
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'Einstellungen nicht geschrieben');
  }
  /** Probelauf ohne Wirkung. */
  async snapDryRun(label) {
    const r = await this.t.run(`snap-dryrun ${label}`, 120000);
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(r.stderr.trim() || 'Probelauf fehlgeschlagen');
    return `${r.stdout}${r.stderr}`.trim().slice(-4000);
  }
  async snapCron(action) { const r = await this.t.run(`snap-cron ${action}`, 20000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Cron nicht geändert'); return r.stdout.trim(); }

  // ---- Backup-Steuerung (Prüfskript ab Version 8)
  /** Ist der Speicher (z. B. der PBS) auf diesem Host aktiv? */
  async storageActive(name) {
    const r = await this.t.run(`storage-status ${name}`, 30000);
    const line = r.stdout.split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[0] === name);
    return { known: !!line, active: line?.[2] === 'active', raw: r.stdout.trim().slice(0, 300) };
  }
  /** Startet vzdump als eigenen Dienst auf dem Host. sel: {select:'all'|'exclude'|'only', ids:number[]} */
  async backupStart(storage, sel) {
    const arg = sel.select === 'all' ? 'all' : `${sel.select} ${sel.ids.join(',')}`;
    const r = await this.t.run(`backup-start ${storage} ${arg}`, 60000);
    if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim().slice(0, 300) || 'Backup konnte nicht gestartet werden');
  }
  // ---- Stromsparen (Prüfskript ab Version 13)
  async energy() { const r = await this.t.run('energie', 60000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Bestandsaufnahme nicht lesbar'); return parseEnergy(r.stdout); }
  async aspmApply() { const r = await this.t.run('aspm-apply', 120000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'ASPM nicht eingeschaltet'); return r.stdout.trim(); }
  async aspmOff(addr) { const r = await this.t.run(`aspm-off ${addr}`, 30000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'ASPM nicht ausgeschaltet'); return r.stdout.trim(); }
  async aspmBoot(on) { const r = await this.t.run(`aspm-boot ${on ? 'on' : 'off'}`, 30000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Dienst nicht geändert'); return r.stdout.trim(); }
  async aspmExclude(addrs) { const r = await this.t.run(`aspm-exclude ${addrs.length ? addrs.join(',') : 'none'}`, 30000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Ausnahmen nicht gespeichert'); }

  /** Netzwerkkarte für Wake-on-LAN (Prüfskript ab Version 9). */
  async netinfo() { const r = await this.t.run('netinfo', 15000); return r.code === 0 ? parseNetinfo(r.stdout) : {}; }
  async poweroff() { const r = await this.t.run('poweroff', 30000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Herunterfahren abgelehnt'); }

  /** Kernel-Meldungen zu Verbindungsfehlern der letzten 48 h (braucht Prüfskript ab Version 5). */
  async kernelLog() { const r = await this.t.run('kernel', 30000); if (r.code !== 0) throw new Error(r.stderr.trim() || 'Kernel-Meldungen nicht lesbar'); return parseKernelLog(r.stdout); }

  /** Test starten. plan: {test:'short'|'long'} oder {test:'select', from, to}. */
  async startTest(device, plan) {
    const cmd = plan.test === 'select' ? `select ${device} ${plan.from} ${plan.to}` : `test ${device} ${plan.test}`;
    const r = await this.t.run(cmd, 60000);
    let ok = r.code === 0;
    try { const j = JSON.parse(r.stdout); ok = ok && (j.smartctl?.exit_status ?? 0) === 0; } catch { /* keine JSON-Ausgabe */ }
    if (!ok) throw new Error(r.stderr.trim() || r.stdout.trim().slice(0, 300) || 'Test konnte nicht gestartet werden');
  }

  async abortTest(device) {
    const r = await this.t.run(`test ${device} abort`, 30000);
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'Abbruch fehlgeschlagen');
  }
}
