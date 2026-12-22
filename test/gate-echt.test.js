// Ende-zu-Ende: HostClient -> echtes Prüfskript (host-setup/gate.sh) in einem Sandkasten.
// So fallen Fehler auf, die die Demo nicht zeigt, z. B. dass das Prüfskript ein Zeichen ablehnt, das das Tool schickt
// (am 16.11.2026: „gate: unerlaubte Zeichen“ beim Komma in der Ausschlussliste).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HostClient } from '../src/hostapi.js';

const T = mkdtempSync(path.join(tmpdir(), 'gate-echt-'));
const P = (f) => path.join(T, f);
const bin = P('bin'); mkdirSync(bin);
const fake = (name, body) => { writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
// Aufrufe protokollieren statt ausführen
fake('systemd-run', `echo "systemd-run $*" >> "${P('aufrufe.log')}"`);
fake('vzdump', 'exit 0');
fake('pvesm', 'printf "Name Type Status Total Used Available %%\\n$3 pbs active 100 50 50 50%%\\n"');
// Wie Proxmox: ohne --source all/active liefert die Aufgabenliste nur beendete Aufgaben, ein laufendes Backup fehlt dann.
fake('pvesh', `if [[ "$*" == *"/tasks "* ]]; then
  fin='{"upid":"UPID:pve:00000001:00000001:6A000000:vzdump::root@pam:","starttime":1793000000,"endtime":1793000600,"status":"OK","type":"vzdump"}'
  run='{"upid":"UPID:pve:00000002:00000002:6A000100:vzdump::root@pam:","starttime":1793100000,"type":"vzdump"}'
  if [[ "$*" == *"--source all"* || "$*" == *"--source active"* ]]; then echo "[$run,$fin]"; else echo "[$fin]"; fi
fi`);
fake('hostname', 'echo pve');
fake('ip', 'echo "default via 192.168.1.1 dev vmbr0 proto kernel"');
fake('ethtool', 'printf "Settings for $1:\\n\\tWake-on: g\\n"');
writeFileSync(P('autosnap-run'), `#!/usr/bin/env bash\necho "autosnap-run $* FORCE=\${FORCE:-}" >> "${P('aufrufe.log')}"\n`); chmodSync(P('autosnap-run'), 0o755);
writeFileSync(P('rechte'), 'snapshots\nbackup-starten\nherunterfahren\nenergie\n');
fake('dmidecode', 'case "$2" in baseboard-product-name) echo "B760M DS3H";; bios-version) echo F12;; *) echo X;; esac');
fake('lspci', 'printf "0000:03:00.0 SATA controller: ASMedia ASM1166\\n\\t\\tLnkCap:\\tPort #0, ASPM L0s L1, Exit Latency L1 <64us\\n\\t\\tLnkCtl:\\tASPM Disabled; RCB 64 bytes\\n"');
fake('setpci', `echo "setpci $*" >> "${P('aufrufe.log')}"`);
fake('systemctl', `echo "systemctl $*" >> "${P('aufrufe.log')}"; [[ "$1" == is-enabled ]] && echo enabled; exit 0`);
fake('logger', 'exit 0');
fake('zpool', `if [[ "$*" == "list -H -o name" ]]; then printf "rpool\\ntank\\n"; else echo "zpool $*" >> "${P('aufrufe.log')}"; fi`);
writeFileSync(P('pvetools-aspm'), readFileSync('host-setup/pvetools-aspm', 'utf8').replaceAll('/etc/pvetools-aspm.conf', P('aspm.conf'))); chmodSync(P('pvetools-aspm'), 0o755);
writeFileSync(P('aspm.service'), '[Unit]\n');
const gate = readFileSync('host-setup/gate.sh', 'utf8')
  .replaceAll('/etc/diskmon/rechte', P('rechte')).replaceAll('/usr/local/sbin/autosnap-run', P('autosnap-run'))
  .replaceAll('/run/diskmon-snap.lock', P('lock')).replaceAll('/usr/local/sbin/pvetools-aspm', P('pvetools-aspm')).replaceAll('/etc/pvetools-aspm.conf', P('aspm.conf')).replaceAll('/etc/systemd/system/pvetools-aspm.service', P('aspm.service')).replaceAll('/etc/autosnap.conf', P('conf')).replaceAll('/etc/autosnap.disabled', P('disabled'));
writeFileSync(P('gate.sh'), gate);

/** Transport wie SshTransport, aber lokal: der Befehl landet in SSH_ORIGINAL_COMMAND des Prüfskripts. */
const transport = { async run(command) { const r = spawnSync('bash', [P('gate.sh')], { env: { PATH: `${bin}:${process.env.PATH}`, SSH_ORIGINAL_COMMAND: command }, encoding: 'utf8' }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; } };
const client = new HostClient(transport);
const log = () => (existsSync(P('aufrufe.log')) ? readFileSync(P('aufrufe.log'), 'utf8').trim().split('\n') : []);

test('Backup starten über das echte Prüfskript: alle, Ausschlussliste mit Komma, nur bestimmte Gäste', async () => {
  await client.backupStart('pbs', { select: 'all', ids: [] });
  await client.backupStart('pbs', { select: 'exclude', ids: [109, 112, 113, 114, 116, 119, 117, 159, 161, 171] });
  await client.backupStart('pbs', { select: 'only', ids: [118, 121] });
  const l = log().filter((x) => x.startsWith('systemd-run'));
  assert.match(l[0], /vzdump --all 1 --storage pbs --mode snapshot --compress zstd --notes-template \{\{guestname\}\}$/);
  assert.match(l[1], /vzdump --all 1 --exclude 109,112,113,114,116,119,117,159,161,171 --storage pbs/);
  assert.match(l[2], /vzdump 118 121 --storage pbs/);
});

test('Weitere Befehle des Tools über das echte Prüfskript', async () => {
  assert.deepEqual(await client.rights(), ['snapshots', 'backup-starten', 'herunterfahren', 'energie']);
  assert.equal((await client.storageActive('pbs')).active, true);
  assert.equal((await client.snapRun('monthly', { force: true })).ok, true);
  assert.ok(log().some((x) => x === 'autosnap-run monthly FORCE=1'));
  await client.snapConf({ keepHourly: 8, keepWeekly: 1, keepMonthly: 1, pauseDay: 1, monthlyDay: 1 });
  assert.match(readFileSync(P('conf'), 'utf8'), /KEEP_HOURLY=8/);
  await client.poweroff();
  assert.ok(log().some((x) => /systemd-run .*systemctl poweroff/.test(x)));
  const n = await client.netinfo();
  assert.equal(n.dev, 'vmbr0');
  await assert.rejects(() => client.backupStart('pbs', { select: 'exclude', ids: ['1;id'] }), /unerlaubte Zeichen|ungültige Liste/);
});

test('Aufgabenliste über das echte Prüfskript enthält auch das laufende Backup (sonst gibt das Tool nach 10 Minuten auf)', async () => {
  const tasks = await client.backupTasks();
  const running = tasks.filter((t) => t.start && !t.end);
  assert.equal(running.length, 1, 'laufende Aufgabe fehlt: --source all im Prüfskript?');
  assert.equal(tasks.length, 2);
});

test('Energie über das echte Prüfskript: Bestandsaufnahme, ASPM einschalten, Ausnahmen, Start-Dienst', async () => {
  const e = await client.energy();
  assert.equal(e.system['baseboard-product-name'], 'B760M DS3H');
  assert.equal(e.aspm.installed, true); assert.equal(e.aspm.boot, 'enabled');
  assert.deepEqual(e.pci.map((p) => [p.addr, p.cap, p.ctl]), [['0000:03:00.0', 'L0sL1', 'none']]);
  await client.aspmExclude(['0000:03:00.0']);
  assert.equal(readFileSync(P('aspm.conf'), 'utf8'), 'EXCLUDE=0000:03:00.0\n');
  assert.deepEqual((await client.energy()).aspm.exclude, ['0000:03:00.0']);
  assert.match(await client.aspmApply(), /ausgenommen/);
  await client.aspmExclude([]);
  assert.match(await client.aspmApply(), /0000:03:00.0: ASPM L0sL1 eingeschaltet/);
  assert.ok(log().includes('setpci -s 0000:03:00.0 CAP_EXP+10.b=03:03'));
  await client.aspmOff('0000:03:00.0');
  await client.aspmBoot(true);
  assert.ok(log().includes('systemctl enable pvetools-aspm.service'));
  await assert.rejects(() => client.aspmExclude(['0000:03:00.0;id']), /unerlaubte Zeichen|ungültige Adresse/);
  await assert.rejects(() => client.aspmOff('kaputt'), /aspm-off/);
});

test('ZFS-Scrub über das echte Prüfskript: starten, abbrechen, unbekannter Pool', async () => {
  await client.scrub('tank', 'start');
  await client.scrub('rpool', 'stop');
  assert.ok(log().includes('zpool scrub tank'));
  assert.ok(log().includes('zpool scrub -s rpool'));
  await assert.rejects(() => client.scrub('gibtsnicht', 'start'), /unbekannter Pool/);
  await assert.rejects(() => client.scrub('tank', 'pause'), /unbekannte Aktion/);
});

// ---- Verwaiste Snapshots ----
const conf = (node, art, id, text) => { const d = path.join(P('pve'), 'nodes', node, art); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, `${id}.conf`), text); };
conf('pve', 'lxc', 109, 'arch: amd64\nrootfs: local-zfs:subvol-109-disk-0,size=8G\nmp0: local-zfs:subvol-140-disk-1,mp=/daten\n');
conf('pve2', 'qemu-server', 120, 'scsi0: local-zfs:vm-120-disk-0,size=32G\n'); // anderer Knoten im Cluster, hier nur repliziert
writeFileSync(path.join(P('pve'), 'storage.cfg'), 'dir: local\n\tpath /var/lib/vz\n\nzfspool: local-zfs\n\tpool rpool/data\n\tcontent images,rootdir\n\nzfspool: fremd\n\tpool gibtsnicht/data\n');
writeFileSync(P('zfs-snaps'), [
  'rpool/data/subvol-109-disk-0@autohourly1', 'rpool/data/vm-120-disk-0@__replicate_120', 'rpool/data/subvol-140-disk-1@autohourly1',
  'rpool/data/subvol-131-disk-0@autohourly1', 'rpool/data/subvol-131-disk-0@autoweekly1', 'rpool/data/base-130-disk-0@__base__',
  'rpool/data/kopie/subvol-131-disk-0@fremd', 'rpool/data/notizen@alt', 'tank/subvol-131-disk-9@fremd',
].join('\n') + '\n');
fake('mountpoint', `[[ ! -e "${P('kein-pve')}" ]]`);
fake('zfs', `S="${P('zfs-snaps')}"; ziel="\${!#}"
if [[ "$1" == destroy ]]; then echo "zfs $*" >> "${P('aufrufe.log')}"; if [[ -s "${P('busy')}" ]]; then sed -i 1d "${P('busy')}"; echo "cannot destroy '$ziel': dataset is busy" >&2; exit 1; fi; exit 0; fi
[[ "$1" == get ]] && { echo volume; exit; }
[[ "$1" == holds ]] && { cat "${P('holds')}" 2>/dev/null; exit 0; }
[[ "$ziel" == gibtsnicht* ]] && exit 1
if [[ "$*" == "list -H -r -t filesystem,volume -o name "* ]]; then echo "$ziel"; [[ "$ziel" == *base-130* ]] && echo "$ziel/vm-133-disk-0"; exit 0
elif [[ "$*" == *"-t filesystem,volume"* ]]; then cut -d@ -f1 "$S" | grep "^$ziel/" | sort -u | while read -r n; do printf '%s\\t2000\\t5000\\t7000\\n' "$n"; done
elif [[ "$*" == *"-t snapshot"*"creation"* ]]; then grep "^$ziel/" "$S" | while read -r n; do printf '%s\\t1793000000\\t1000\\n' "$n"; done
elif [[ "$*" == "list -H -r -t snapshot -o name "* ]]; then grep "^$ziel@" "$S"
elif [[ "$*" == *"-t snapshot"* ]]; then grep -xF -- "$ziel" "$S"
else echo "$ziel"; fi`);
// mdadm --stop: entfernt das RAID aus dem nachgebauten /sys; steht in „md-klemmt“ etwas, bleibt es bestehen
fake('mdadm', `echo "mdadm $*" >> "${P('aufrufe.log')}"; [[ -e "${P('md-klemmt')}" ]] && exit 1; rm -rf "${P('sysblock')}"/zd16/zd16p*/holders/"\${2##*/}"`);
fake('udevadm', 'exit 0'); fake('sleep', 'exit 0');
writeFileSync(P('gate.sh'), gate.replaceAll('/etc/pve', P('pve')).replaceAll('/dev/zvol', P('zvol')).replaceAll('/sys/block', P('sysblock')).replaceAll('/proc/', `${P('proc')}/`));

test('Verwaiste Snapshots über das echte Prüfskript: nur Platten ohne Gast in den Proxmox-Speichern', async () => {
  const vols = await client.orphans();
  // nicht dabei: vorhandener Gast, Gast auf anderem Knoten, von 109 eingebundene Platte 140, __base__, tiefer liegende Kopie, andere Datasets, andere Pools
  assert.deepEqual(vols.map((v) => v.dataset), ['rpool/data/base-130-disk-0', 'rpool/data/subvol-131-disk-0']);
  assert.deepEqual(vols[0].snaps, [], '__base__ wird nicht angeboten');
  assert.deepEqual([vols[1].vmid, vols[1].freed, vols[1].used], [131, 2000, 7000]);
  assert.deepEqual(vols[1].snaps.map((s) => [s.name, s.label, s.ts]), [['autohourly1', 'hourly', 1793000000000], ['autoweekly1', 'weekly', 1793000000000]]);
});

test('Verwaiste Snapshots löschen über das echte Prüfskript: nur mit Recht, nur wirklich verwaiste', async () => {
  const ds = 'rpool/data/subvol-131-disk-0', destroyed = () => log().filter((x) => x.startsWith('zfs destroy'));
  await assert.rejects(() => client.deleteOrphans(ds, ['autohourly1']), /Recht 'snapshots-loeschen'/);
  writeFileSync(P('rechte'), 'snapshots\nsnapshots-loeschen\n');
  for (const d of ['rpool/data/subvol-109-disk-0', 'rpool/data/vm-120-disk-0', 'rpool/data/subvol-140-disk-1', 'rpool/data/notizen', 'rpool/data/kopie/subvol-131-disk-0', 'tank/subvol-131-disk-9']) {
    await assert.rejects(() => client.deleteOrphans(d, ['autohourly1']), /nicht verwaist/, d);
  }
  await assert.rejects(() => client.deleteOrphans('rpool/data/base-130-disk-0', ['__base__']), /__base__/);
  await assert.rejects(() => client.deleteOrphans(ds, ['autohourly1', 'gibtsnicht']), /gibt es nicht/);
  await assert.rejects(() => client.deleteOrphans(ds, ['autohourly1%autoweekly1']), /unerlaubte Zeichen/);
  await assert.rejects(() => client.deleteOrphans(ds, []), /Argumente/);
  // Ohne eingehängtes /etc/pve sähen alle Gäste gelöscht aus: dann weder suchen noch löschen.
  writeFileSync(P('kein-pve'), '');
  await assert.rejects(() => client.orphans(), /nicht eingehängt/);
  await assert.rejects(() => client.deleteOrphans(ds, ['autohourly1']), /nicht eingehängt/);
  rmSync(P('kein-pve'));
  assert.deepEqual(destroyed(), []);
  await client.deleteOrphans(ds, ['autohourly1', 'autoweekly1']);
  assert.deepEqual(destroyed(), [`zfs destroy ${ds}@autohourly1,autoweekly1`]);
});

test('Übrig gebliebene Platte löschen über das echte Prüfskript: eigenes Recht, dieselbe Prüfung, keine Klone', async () => {
  const ds = 'rpool/data/subvol-131-disk-0', destroyed = () => log().filter((x) => x.startsWith('zfs destroy -r'));
  await assert.rejects(() => client.deleteOrphanDisk(ds), /Recht 'platten-loeschen'/, 'das Recht für Snapshots reicht nicht');
  writeFileSync(P('rechte'), 'platten-loeschen\n');
  for (const d of ['rpool/data', 'rpool', 'rpool/data/subvol-109-disk-0', 'rpool/data/vm-120-disk-0', 'rpool/data/subvol-140-disk-1', 'rpool/data/notizen', 'rpool/data/kopie/subvol-131-disk-0', 'tank/subvol-131-disk-9']) {
    await assert.rejects(() => client.deleteOrphanDisk(d), /nicht verwaist/, d);
  }
  await assert.rejects(() => client.deleteOrphanDisk('rpool/data/base-130-disk-0'), /andere Platten/);
  await assert.rejects(() => client.deleteOrphanDisk(`${ds}@autohourly1`), /Argumente/);
  await assert.rejects(() => client.deleteOrphanDisk('-r rpool'), /Argumente/);
  writeFileSync(P('kein-pve'), '');
  await assert.rejects(() => client.deleteOrphanDisk(ds), /nicht eingehängt/);
  rmSync(P('kein-pve'));
  assert.deepEqual(destroyed(), []);
  await client.deleteOrphanDisk(ds);
  assert.deepEqual(destroyed(), [`zfs destroy -r ${ds}`]);
});

test('Belegte Platte: der Grund wird genannt und vorher nichts gelöscht, kurz belegt wird erneut versucht', async () => {
  const ds = 'rpool/data/subvol-131-disk-0', destroyed = () => log().filter((x) => x.startsWith('zfs destroy -r')).length;
  const file = (f, text) => { mkdirSync(path.dirname(P(f)), { recursive: true }); writeFileSync(P(f), text); };
  const vorher = destroyed(), dev = P('dev/zd16');
  file('proc/mounts', ''); file('proc/swaps', ''); file('dev/zd16', '');
  mkdirSync(path.dirname(P(`zvol/${ds}`)), { recursive: true }); symlinkSync(dev, P(`zvol/${ds}`));
  // VM läuft noch, obwohl ihre Konfiguration weg ist; zd160 ist eine andere Platte
  file('proc/4711/cmdline', '/usr/bin/kvm\0-id\x00131\0-name\0alt\0'); file('proc/4711/comm', 'kvm\n'); mkdirSync(P('proc/4711/fd')); symlinkSync(dev, P('proc/4711/fd/12'));
  file('proc/99/cmdline', 'cat\0'); file('proc/99/comm', 'cat\n'); mkdirSync(P('proc/99/fd')); symlinkSync(`${dev}0`, P('proc/99/fd/3'));
  await assert.rejects(() => client.deleteOrphanDisk(ds), (e) => /es wurde nichts gelöscht\. Grund: VM 131 läuft noch \(Prozess 4711\)\.$/.test(e.message));
  rmSync(P('proc/4711'), { recursive: true });
  // LVM der VM auf dem Host aktiv, Partition eingehängt, Snapshot gesperrt
  file('sysblock/zd16/zd16p3/holders/dm-5/dm/name', 'gast-root\n'); file('sysblock/zd16/zd16p3/holders/dm-5/dm/uuid', 'LVM-abc\n');
  file('proc/mounts', `${dev}p1 /mnt/alt ext4 rw 0 0\n${dev}0 /mnt/fremd ext4 rw 0 0\n`); file('holds', `${ds}@autohourly1\tbehalten\tMon Nov 2\n`);
  await assert.rejects(() => client.deleteOrphanDisk(ds), (e) => /LVM-Volume.*gast-root/.test(e.message) && /unter \/mnt\/alt/.test(e.message) && !/fremd/.test(e.message) && /autohourly1 ist gesperrt.*behalten/.test(e.message));
  rmSync(P('sysblock'), { recursive: true }); file('proc/mounts', ''); rmSync(P('holds'));
  assert.equal(destroyed(), vorher, 'bei belegter Platte darf zfs destroy nicht laufen');
  file('busy', 'x\n');
  await client.deleteOrphanDisk(ds);
  assert.equal(destroyed(), vorher + 2, 'zweiter Versuch klappt');
  file('busy', 'x\n'.repeat(5));
  await assert.rejects(() => client.deleteOrphanDisk(ds), /nicht gelöscht \(ihre Snapshots möglicherweise schon\)\. Was sie belegt, ließ sich nicht feststellen/);
});

test('Platte mit RAIDs des Gastes, die der Host eingebunden hat: nur eigene, unbenutzte RAIDs werden gestoppt', async () => {
  const ds = 'rpool/data/subvol-131-disk-0', calls = (x) => log().filter((l) => l.startsWith(x)).length;
  const file = (f, text) => { mkdirSync(path.dirname(P(f)), { recursive: true }); writeFileSync(P(f), text); };
  const aufbau = () => {
    rmSync(P('sysblock'), { recursive: true, force: true }); file('proc/mounts', ''); file('proc/swaps', '');
    for (const [md, part] of [['md127', 'zd16p1'], ['md126', 'zd16p2']]) { mkdirSync(P(`sysblock/zd16/${part}/holders/${md}`), { recursive: true }); mkdirSync(P(`sysblock/${md}/slaves/${part}`), { recursive: true }); mkdirSync(P(`sysblock/${md}/holders`)); }
  };
  writeFileSync(P('busy'), '');
  const stop0 = calls('mdadm'), destroy0 = calls('zfs destroy -r');
  const abgelehnt = async (re) => { await assert.rejects(() => client.deleteOrphanDisk(ds), (e) => /es wurde nichts gelöscht/.test(e.message) && re.test(e.message)); };
  aufbau(); mkdirSync(P('sysblock/md126/slaves/sdb1')); await abgelehnt(/md126 .*auch auf anderen Platten \(sdb1\)/);
  aufbau(); mkdirSync(P('sysblock/md126/slaves/zd160p1')); await abgelehnt(/anderen Platten \(zd160p1\)/);
  aufbau(); mkdirSync(P('sysblock/md127/holders/dm-3')); await abgelehnt(/md127 .*von dm-3 benutzt/);
  aufbau(); file('proc/mounts', '/dev/md127 /mnt/x ext4 rw 0 0\n'); await abgelehnt(/md127 .*eingehängt/);
  aufbau(); file('proc/swaps', '/dev/md126 partition 1 0 -2\n'); await abgelehnt(/md126 .*Swap/);
  assert.equal(calls('mdadm'), stop0, 'bei einem Hindernis wird auch das andere RAID nicht angefasst');
  aufbau(); writeFileSync(P('md-klemmt'), ''); await abgelehnt(/md126 .*nicht stoppen; das RAID md127/); rmSync(P('md-klemmt'));
  assert.equal(calls('zfs destroy -r'), destroy0);
  aufbau(); await client.deleteOrphanDisk(ds);
  assert.deepEqual(log().filter((l) => /^(mdadm|zfs destroy)/.test(l)).slice(-3), ['mdadm --stop /dev/md126', 'mdadm --stop /dev/md127', `zfs destroy -r ${ds}`]);
});

test('Snapshot-Pläne über das echte Prüfskript: Befehle des Tools kommen an, ein zu alter Wrapper wird abgelehnt', async () => {
  writeFileSync(P('rechte'), 'snapshots\n');
  const old = await client.snapPlan('daily', 7, [109, 112]);
  assert.equal(old.ok, false); assert.match(old.text, /zu alt für Pläne/);
  writeFileSync(P('autosnap-run'), `#!/usr/bin/env bash\n# autosnap-run v3\necho "autosnap-run $*" >> "${P('aufrufe.log')}"\n`);
  const ids = Array.from({ length: 70 }, (_, i) => 100 + i);
  assert.equal((await client.snapPlan('daily', 7, ids)).ok, true);
  assert.deepEqual(log().slice(-2), [`autosnap-run daily 7 ${ids.slice(0, 64).join(',')}`, `autosnap-run daily 7 ${ids.slice(64).join(',')}`]);
  fake('pct', `echo "pct $*" >> "${P('aufrufe.log')}"`);
  await client.snapDelete('lxc', 109, ['autohourly261104090501', 'automonthly261101004501']);
  assert.deepEqual(log().slice(-2), ['pct delsnapshot 109 autohourly261104090501', 'pct delsnapshot 109 automonthly261101004501']);
  await assert.rejects(() => client.snapDelete('lxc', 109, ['vor-update']), /nur Snapshots von autosnap/);
});
