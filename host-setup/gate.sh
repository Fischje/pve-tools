#!/usr/bin/env bash
# Prüfskript für den SSH-Zugang von PVE-Tools (läuft AUF dem Proxmox-Host).
#
# Zweck: Der SSH-Schlüssel des Tools darf auf dem Host nur diese kleine Liste von Befehlen ausführen.
# Aufruf: Per sudo aus authorized_keys (command="sudo /etc/diskmon/gate.sh"). Der Befehl des Tools steht
#         in $SSH_ORIGINAL_COMMAND. Alles, was nicht auf der Positivliste steht, wird abgelehnt.
# Installation: host-setup/setup-host.sh kopiert diese Datei nach /etc/diskmon/gate.sh (gehört root).
#
# Erlaubte Befehle:
#   version                      Version dieses Prüfskripts
#   list                         Platten auflisten (lsblk, JSON)
#   uptime                       Sekunden seit dem Hochfahren
#   zpool                        zpool status (falls ZFS vorhanden)
#   zpoollist                    zpool list: Größe, belegt, frei, Fragmentierung (falls ZFS vorhanden)
#   smart <dev> [standby]        smartctl -j -a; mit "standby" wird eine schlafende Platte nicht geweckt
#   test <dev> short|long|abort  Selbsttest starten bzw. abbrechen
#   select <dev> <von> <bis>     Selektiver Selbsttest über einen Sektorbereich (nur Zahlen)
#   scrub <pool> start|stop      ZFS-Scrub eines vorhandenen Pools starten bzw. abbrechen (zpool scrub / zpool scrub -s)
# Nur lesend, für Backup- und Snapshot-Überwachung (nur auf PVE-Hosts):
#   guests                       LXC und VMs dieses Knotens (JSON, mit Tags und Status)
#   snapshots                    alle Snapshots aller Gäste dieses Knotens (JSON je Gast)
#   tasks                        letzte vzdump-Aufgaben dieses Knotens, laufende und beendete (JSON)
#   tasklog <UPID>               Protokoll einer vzdump-Aufgabe (JSON)
#   verwaiste-snapshots          ZFS-Snapshots von Gast-Platten, deren Gast es nicht mehr gibt (nur in den ZFS-Speichern aus storage.cfg)
#   autosnap                     Zustand der Snapshot-Skripte (Schalter, Aufbewahrung, Cron, letzte Meldungen)
#   rechte                       Welche Rechtegruppen für dieses Skript freigegeben sind (Datei /etc/diskmon/rechte)
#   energie                      Bestandsaufnahme Stromsparen: System/BIOS, CPU-Regelung, C-States, ASPM je PCIe-Gerät, SATA (nur lesend)
#   netinfo                      Netzwerkkarte für Wake-on-LAN: Name, MAC-Adresse, Wake-on-Zustand (nur lesend)
#   kernel                       Kernel-Meldungen der letzten 48 h zu SATA/NVMe-Verbindungsfehlern (nur ausgewählte Zeilen)
# Schreibende Befehle, nur wenn die Rechtegruppe "snapshots" bei der Einrichtung freigegeben wurde (mit dem root-Passwort):
#   snap-run hourly|weekly|monthly [force]   startet den vorhandenen /usr/local/sbin/autosnap-run mit dieser Bezeichnung
#   snap-switch on|off                       setzt/löscht /etc/autosnap.disabled (Snapshots aus/an)
#   snap-conf <stündlich> <wöchentlich> <monatlich> <pausentag> <monatstag>
#                                            schreibt /etc/autosnap.conf (Aufbewahrung 1–99/1–52/1–36, Pausentag 0=keiner oder 1–7, Monatstag 1–28)
#   snap-dryrun hourly|weekly|monthly        Probelauf ohne Wirkung (zeigt, welche Container betroffen wären)
#   snap-plan hourly|daily|weekly|monthly <behalten> <ids>   Lauf nur für die Gäste <ids> (Ziffern, Komma getrennt) mit dieser Aufbewahrung
#   snap-loeschen lxc|qemu <id> <name>[,<name>…]  Snapshots eines Gastes löschen, nur solche von autosnap (Name auto<Stufe><Zeit>)
# Verwaiste Snapshots löschen (PVE-Hosts, Recht "snapshots-loeschen"):
#   verwaist-loeschen <dataset>@<snap>[,<snap>…]  zfs destroy für einzelne Snapshots. Das Skript prüft vorher selbst noch einmal, dass es den
#                                            Gast nicht mehr gibt. Platten (Datasets, Volumes) löscht dieser Befehl nie.
# Übrig gebliebene Platten löschen (PVE-Hosts, Recht "platten-loeschen"):
#   platte-loeschen <dataset>                zfs destroy -r für eine Gast-Platte samt ihren Snapshots, nur nach derselben Prüfung
# Backups (PVE-Hosts, Recht "backup-starten") und Herunterfahren (PBS, Recht "herunterfahren"):
#   storage-status <name>                    Zustand eines Speichers (lesend, ohne Recht), z. B. ob der PBS erreichbar ist
#   backup-start <speicher> all              vzdump --all 1 als eigener systemd-Dienst (läuft weiter, auch wenn die SSH-Verbindung abbricht)
#   backup-start <speicher> exclude <ids>    dito, ohne die Gäste <ids> (Ziffern, Komma getrennt)
#   backup-start <speicher> only <ids>       dito, nur diese Gäste
#   poweroff                                 fährt den Host in 20 Sekunden herunter
# Stromsparen (Recht "energie"):
#   aspm-apply                               ASPM für alle geeigneten PCIe-Geräte einschalten (pvetools-aspm, bis zum Neustart)
#   aspm-off <adresse>                       ASPM für ein Gerät ausschalten (bis zum Neustart)
#   aspm-boot on|off                         pvetools-aspm.service bei jedem Start ausführen oder nicht
#   aspm-exclude <adressen>|none             Ausnahmeliste schreiben (Komma getrennt, z. B. 0000:03:00.0)
#   snap-cron on|off|status                  benennt /etc/cron.d/proxmox-autosnap um (aus) bzw. zurück (an), damit nie zwei Auslöser laufen
set -euo pipefail

# Version dieses Prüfskripts. Das Tool vergleicht sie mit der eigenen und zeigt veraltete Hosts an. Bei Änderungen hochzählen.
GATE_VERSION=19

fail() { echo "gate: $*" >&2; exit 64; }

cmd="${SSH_ORIGINAL_COMMAND:-}"
[[ -n "$cmd" ]] || fail "kein Befehl"
# Erlaubt: Buchstaben, Ziffern und / : @ . _ - , sowie Leerzeichen (Komma für Listen von Gast-IDs). Keine Shell-Sonderzeichen.
[[ "$cmd" =~ ^[A-Za-z0-9/\ :@._,-]+$ ]] || fail "unerlaubte Zeichen"
read -r -a a <<< "$cmd"

dev_ok() {
  local d="$1" name
  [[ "$d" =~ ^/dev/(sd[a-z]{1,3}|nvme[0-9]{1,2}n[0-9]{1,2})$ ]] || fail "ungültiges Gerät"
  name="${d#/dev/}"
  # Das Gerät muss eine echte Platte laut lsblk sein (keine Partition, kein Loop-Gerät).
  lsblk -dn -o NAME,TYPE | awk -v n="$name" '$1==n && $2=="disk" {found=1} END {exit !found}' || fail "keine Platte: $d"
}
num_ok() { [[ "$1" =~ ^[0-9]{1,13}$ ]] || fail "keine Zahl: $1"; }

RECHTE=/etc/diskmon/rechte
recht() { [[ -r "$RECHTE" ]] && grep -qx "$1" "$RECHTE"; }
need() { recht "$1" || fail "Recht '$1' ist für diesen Host nicht freigegeben (Reiter Hosts einrichten, Skript aktualisieren)"; }

# ---- Verwaiste Snapshots: Platten in den ZFS-Speichern von Proxmox, zu denen es in keiner Gast-Konfiguration mehr etwas gibt.
# Im Zweifel gilt eine Platte als "gehört noch jemandem": Lässt sich die Konfiguration nicht sicher lesen, bricht das Skript ab.
declare -A GAST=() BELEGT=()
SPEICHER=()
verwaist_vorbereiten() {
  local liste text ids namen x
  # /etc/pve ist ein eingehängtes Dateisystem (pmxcfs). Ist es nicht da, sähen alle Gäste gelöscht aus.
  mountpoint -q /etc/pve || fail "/etc/pve ist nicht eingehängt (Dienst pve-cluster), Gäste nicht sicher bestimmbar"
  # Alle Knoten eines Clusters, damit Kopien von Gästen anderer Knoten (Replikation) nicht als verwaist gelten.
  liste="$(find /etc/pve/nodes -type f \( -path '*/lxc/*.conf' -o -path '*/qemu-server/*.conf' \))" || fail "Gast-Konfiguration nicht lesbar"
  [[ -n "$liste" ]] || fail "keine Gast-Konfiguration gefunden, Gäste nicht sicher bestimmbar"
  ids="$(sed -n 's#.*/\([0-9]\{1,9\}\)\.conf$#\1#p' <<< "$liste")"
  for x in $ids; do GAST[$x]=1; done
  # Platten, die in irgendeiner Konfiguration stehen, auch wenn ihre Nummer zu einem anderen Gast gehört.
  text="$(while IFS= read -r x; do cat "$x" || exit 1; done <<< "$liste")" || fail "Gast-Konfiguration nicht lesbar"
  namen="$(grep -oE '(vm|subvol|base|basevol)-[0-9]+-[A-Za-z0-9_.-]+' <<< "$text" || true)"
  for x in $namen; do BELEGT[$x]=1; done
  text="$(cat /etc/pve/storage.cfg)" || fail "storage.cfg nicht lesbar"
  mapfile -t SPEICHER < <(awk '/^[a-z]+:/ { z = ($1 == "zfspool:") } z && $1 == "pool" { print $2 }' <<< "$text" | sort -u)
}
# verwaist <dataset> <speicher>: Gast-Platte direkt in diesem Speicher, deren Gast es nicht mehr gibt? Setzt VMID.
verwaist() {
  local rest="${1#"$2"/}"
  [[ "$rest" != "$1" && "$rest" =~ ^((base|basevol)-[0-9]+-[A-Za-z0-9_.-]+/)?(vm|subvol|base|basevol)-([0-9]+)-[A-Za-z0-9_.-]+$ ]] || return 1
  VMID="${BASH_REMATCH[4]}"
  [[ -z "${GAST[$VMID]:-}" && -z "${BELEGT[${rest##*/}]:-}" ]]
}

# md_grund <md> <zd>: Warum darf dieses Software-RAID nicht gestoppt werden? Leer = es liegt nur auf der Platte <zd> und nichts benutzt es.
md_grund() {
  local md="$1" zd="$2" s
  for s in "/sys/block/$md/slaves"/*; do
    s="${s##*/}"
    [[ "$s" =~ ^${zd}(p[0-9]+)?$ ]] || { echo "das RAID $md auf dem Host benutzt sie und liegt auch auf anderen Platten ($s)"; return 0; }
  done
  for s in "/sys/block/$md/holders"/* "/sys/block/$md/$md"p*/holders/*; do
    [[ -e "$s" ]] || continue
    echo "das RAID $md auf dem Host benutzt sie und wird selbst von ${s##*/} benutzt"; return 0
  done
  if grep -qE "^/dev/$md(p[0-9]+)?[[:space:]]" /proc/mounts /proc/swaps 2>/dev/null; then echo "das RAID $md auf dem Host benutzt sie und ist eingehängt oder als Swap aktiv"; fi
}
# belegt_von <dataset>: Was hält diese Platte noch offen? Nur lesend, eine Zeile je Grund, leer = nichts gefunden.
# Zeilen "md: <name>" sind unbenutzte RAIDs, die nur auf dieser Platte liegen. Der Host setzt sie beim Start von selbst aus den
# Partitionen im Gast zusammen. Sie lassen sich gefahrlos stoppen.
belegt_von() {
  local ds="$1" snaps dev name h n m pid pids
  snaps="$(zfs list -H -r -t snapshot -o name "$ds" 2>/dev/null || true)"
  if [[ -n "$snaps" ]]; then
    while IFS=$'\t' read -r n h _; do [[ -z "$n" ]] || echo "Snapshot ${n#*@} ist gesperrt (zfs hold „$h“)"; done < <(xargs -d '\n' zfs holds -H <<< "$snaps" 2>/dev/null || true)
  fi
  pids=""
  if [[ "$(zfs get -H -o value type "$ds" 2>/dev/null || true)" == volume ]]; then
    dev="$(readlink -f "/dev/zvol/$ds" 2>/dev/null || true)"; name="${dev##*/}"
    [[ "$name" =~ ^zd[0-9]+$ ]] || return 0
    for h in "/sys/block/$name/holders"/* "/sys/block/$name/$name"p*/holders/*; do
      [[ -e "$h" ]] || continue
      if [[ "${h##*/}" =~ ^md[0-9]+$ ]]; then
        n="$(md_grund "${h##*/}" "$name")"; echo "${n:-md: ${h##*/}}"; continue
      fi
      n="$(cat "$h/dm/name" 2>/dev/null || true)"
      case "$(cat "$h/dm/uuid" 2>/dev/null || true)" in
        LVM-*) echo "auf dem Host ist ein LVM-Volume von dieser Platte aktiv (${n:-${h##*/}})" ;;
        *) echo "auf dem Host benutzt das Gerät ${n:-${h##*/}} diese Platte" ;;
      esac
    done
    while read -r m; do echo "auf dem Host eingehängt unter $m"; done < <(awk -v d="$dev" '$1 == d || index($1, d "p") == 1 { print $2 }' /proc/mounts)
    if awk -v d="$dev" '$1 == d || index($1, d "p") == 1 { f = 1 } END { exit !f }' /proc/swaps 2>/dev/null; then echo "auf dem Host als Swap aktiv"; fi
    if { zpool status -LP 2>/dev/null || true; } | grep -qE "[[:space:]]$dev(p[0-9]+)?[[:space:]]"; then echo "ein auf dem Host importierter ZFS-Pool liegt auf dieser Platte"; fi
    pids="$(find /proc/[0-9]*/fd -maxdepth 1 \( -lname "$dev" -o -lname "${dev}p[0-9]*" \) 2>/dev/null | sed -n 's#.*/\([0-9]*\)/fd/.*#\1#p' | sort -un || true)"
  else
    m="$(awk -v d="$ds" '$1 == d { print $2; exit }' /proc/mounts)"
    if [[ -n "$m" ]] && command -v fuser >/dev/null 2>&1; then pids="$(fuser -m "$m" 2>/dev/null || true)"; fi
  fi
  n=0
  for pid in $pids; do
    n=$((n + 1)); (( n <= 5 )) || { echo "und weitere Prozesse"; break; }
    h="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    if [[ "$h" =~ kvm.*\ -id\ ([0-9]+)\  ]]; then echo "VM ${BASH_REMATCH[1]} läuft noch (Prozess $pid)"
    else echo "Prozess $pid ($(cat "/proc/$pid/comm" 2>/dev/null || echo ?)) hat sie geöffnet"; fi
  done
}

case "${a[0]}" in
  version)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    echo "$GATE_VERSION" ;;
  list)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    exec lsblk -J -d -b -o NAME,TYPE,MODEL,SERIAL,SIZE,ROTA,TRAN ;;
  uptime)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    cut -d' ' -f1 /proc/uptime ;;
  zpool)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    if command -v zpool >/dev/null 2>&1; then exec zpool status -p; fi ;;
  zpoollist)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    if command -v zpool >/dev/null 2>&1; then exec zpool list -H -p -o name,size,alloc,free,frag,cap,health; fi ;;
  smart)
    [[ ${#a[@]} -ge 2 && ${#a[@]} -le 3 ]] || fail "Argumente: smart <dev> [standby]"
    dev_ok "${a[1]}"
    if [[ "${a[2]:-}" == "standby" ]]; then exec smartctl -j -a -n standby "${a[1]}"; fi
    [[ -z "${a[2]:-}" ]] || fail "unbekannte Option"
    exec smartctl -j -a "${a[1]}" ;;
  test)
    [[ ${#a[@]} -eq 3 ]] || fail "Argumente: test <dev> short|long|abort"
    dev_ok "${a[1]}"
    case "${a[2]}" in
      short) exec smartctl -j -t short "${a[1]}" ;;
      long)  exec smartctl -j -t long "${a[1]}" ;;
      abort) exec smartctl -j -X "${a[1]}" ;;
      *) fail "unbekannter Testtyp" ;;
    esac ;;
  select)
    [[ ${#a[@]} -eq 4 ]] || fail "Argumente: select <dev> <von> <bis>"
    dev_ok "${a[1]}"; num_ok "${a[2]}"; num_ok "${a[3]}"
    (( a[2] <= a[3] )) || fail "von muss kleiner als bis sein"
    exec smartctl -j -t "select,${a[2]}-${a[3]}" "${a[1]}" ;;
  scrub)
    [[ ${#a[@]} -eq 3 ]] || fail "Argumente: scrub <pool> start|stop"
    [[ "${a[1]}" =~ ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$ ]] || fail "ungültiger Poolname"
    command -v zpool >/dev/null 2>&1 || fail "kein ZFS auf diesem Host"
    # Nur Pools, die es auf diesem Host wirklich gibt.
    { zpool list -H -o name 2>/dev/null || true; } | grep -qxF -- "${a[1]}" || fail "unbekannter Pool: ${a[1]}"
    case "${a[2]}" in
      start) exec zpool scrub "${a[1]}" ;;
      stop)  exec zpool scrub -s "${a[1]}" ;;
      *) fail "unbekannte Aktion" ;;
    esac ;;
  guests)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    command -v pvesh >/dev/null 2>&1 || exit 0
    node="$(hostname -s)"
    for t in lxc qemu; do printf '%s\t' "$t"; pvesh get "/nodes/$node/$t" --output-format json | tr -d '\n'; echo; done ;;
  snapshots)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    command -v pvesh >/dev/null 2>&1 || exit 0
    node="$(hostname -s)"
    for t in lxc qemu; do
      for id in $(pvesh get "/nodes/$node/$t" --output-format json | grep -oE '"vmid": *"?[0-9]+' | grep -oE '[0-9]+$'); do
        printf '%s\t%s\t' "$t" "$id"; pvesh get "/nodes/$node/$t/$id/snapshot" --output-format json | tr -d '\n'; echo
      done
    done ;;
  verwaiste-snapshots)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    command -v pvesh >/dev/null 2>&1 && command -v zfs >/dev/null 2>&1 || exit 0
    verwaist_vorbereiten
    for p in "${SPEICHER[@]}"; do
      zfs list -H -o name "$p" >/dev/null 2>&1 || continue # Speicher eines anderen Knotens oder Pool nicht importiert
      platten="$(zfs list -H -p -r -t filesystem,volume -o name,usedbysnapshots,referenced,used "$p")" || fail "Platten in $p nicht lesbar"
      snaps="$(zfs list -H -p -r -t snapshot -o name,creation,used "$p")" || fail "Snapshots in $p nicht lesbar"
      while IFS=$'\t' read -r n s r u; do
        if verwaist "$n" "$p"; then printf 'platte\t%s\t%s\t%s\t%s\t%s\n' "$n" "$VMID" "$s" "$r" "$u"; fi
      done <<< "$platten"
      while IFS=$'\t' read -r n c u; do
        # __base__ gehört zu Vorlagen und trägt verknüpfte Klone.
        [[ -n "$n" && "${n#*@}" != __base__ ]] || continue
        if verwaist "${n%%@*}" "$p"; then printf 'snap\t%s\t%s\t%s\n' "$n" "$c" "$u"; fi
      done <<< "$snaps"
    done ;;
  verwaist-loeschen)
    need snapshots-loeschen
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^([A-Za-z0-9][A-Za-z0-9_.:/-]{0,200})@([A-Za-z0-9_.:-]+(,[A-Za-z0-9_.:-]+){0,49})$ ]] || fail "Argumente: verwaist-loeschen <dataset>@<snap>[,<snap>…]"
    ds="${BASH_REMATCH[1]}"; liste="${BASH_REMATCH[2]}"
    command -v pvesh >/dev/null 2>&1 && command -v zfs >/dev/null 2>&1 || fail "kein Proxmox-Host mit ZFS"
    verwaist_vorbereiten
    ok=0
    for p in "${SPEICHER[@]}"; do if verwaist "$ds" "$p"; then ok=1; break; fi; done
    (( ok )) || fail "nicht verwaist: $ds gehört zu einem vorhandenen Gast oder ist keine Gast-Platte"
    IFS=, read -r -a sn <<< "$liste"
    for s in "${sn[@]}"; do
      [[ "$s" != __base__ ]] || fail "__base__ wird nicht gelöscht"
      zfs list -H -t snapshot -o name "$ds@$s" >/dev/null 2>&1 || fail "Snapshot gibt es nicht: $s"
    done
    # Immer mit @ und ohne -r/-R: So kann der Befehl nur diese Snapshots löschen, nie die Platte oder Klone.
    exec zfs destroy "$ds@$liste" ;;
  platte-loeschen)
    need platten-loeschen
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,200}$ ]] || fail "Argumente: platte-loeschen <dataset>"
    ds="${a[1]}"
    command -v pvesh >/dev/null 2>&1 && command -v zfs >/dev/null 2>&1 || fail "kein Proxmox-Host mit ZFS"
    verwaist_vorbereiten
    ok=0
    for p in "${SPEICHER[@]}"; do if verwaist "$ds" "$p"; then ok=1; break; fi; done
    (( ok )) || fail "nicht verwaist: $ds gehört zu einem vorhandenen Gast oder ist keine Gast-Platte"
    # -r löscht auch darunter liegende Platten (verknüpfte Klone einer Vorlage). Deshalb nur, wenn es keine gibt.
    unter="$(zfs list -H -r -t filesystem,volume -o name "$ds")" || fail "Platte gibt es nicht: $ds"
    [[ "$unter" == "$ds" ]] || fail "unter $ds liegen noch andere Platten"
    # Ohne -R und -f: Hängt ein Klon daran oder ist die Platte in Benutzung, lehnt ZFS ab.
    # Vorher nachsehen: zfs destroy -r löscht sonst erst die Snapshots und scheitert dann an der belegten Platte.
    belegt_ende() { echo "belegt: nichts gelöscht" >&2; sort -u <<< "$1" | sed 's/^/grund: /' >&2; exit 1; }
    alle="$(belegt_von "$ds" || true)"
    grund="$(grep -v '^md: ' <<< "$alle" || true)"
    [[ -z "$grund" ]] || belegt_ende "$grund"
    # Übrig sind höchstens RAIDs, die nur auf dieser Platte liegen: stoppen (ändert keine Daten, der Kernel lehnt ab, wenn sie benutzt werden).
    # udev kann sie gleich wieder zusammensetzen, deshalb danach noch einmal nachsehen.
    for i in 1 2 3 4 5; do
      mds="$(sed -n 's/^md: //p' <<< "$alle" | sort -u)"
      [[ -n "$mds" ]] || break
      command -v mdadm >/dev/null 2>&1 || belegt_ende "das RAID $(paste -sd, <<< "$mds") auf dem Host benutzt sie, und mdadm fehlt zum Stoppen"
      for m in $mds; do mdadm --stop "/dev/$m" >/dev/null 2>&1 || true; done
      if command -v udevadm >/dev/null 2>&1; then udevadm settle --timeout=5 >/dev/null 2>&1 || true; fi
      alle="$(belegt_von "$ds" || true)"
      grund="$(grep -v '^md: ' <<< "$alle" || true)"
      [[ -z "$grund" ]] || belegt_ende "$grund"
      [[ -z "$alle" || $i -eq 5 ]] || sleep 1
    done
    [[ -z "$alle" ]] || belegt_ende "$(sed 's/^md: \(.*\)/das RAID \1 auf dem Host benutzt sie und ließ sich nicht stoppen/' <<< "$alle")"
    # "dataset is busy" kann kurz nach einem Zugriff auftreten (udev). Wie Proxmox selbst ein paar Mal versuchen.
    for i in 1 2 3 4 5; do
      if err="$(zfs destroy -r "$ds" 2>&1)"; then exit 0; fi
      [[ "$err" == *"dataset is busy"* ]] || break
      (( i == 5 )) || sleep 1
    done
    echo "$err" >&2
    if [[ "$err" == *"dataset is busy"* ]]; then
      grund="$(belegt_von "$ds" | sed 's/^md: /RAID auf dem Host: /' || true)"; sed 's/^/grund: /' <<< "${grund:-unbekannt}" >&2
    fi
    exit 1 ;;
  tasks)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    command -v pvesh >/dev/null 2>&1 || exit 0
    # --source all: auch laufende Aufgaben (Standard wäre nur beendete, dann sieht das Tool ein laufendes Backup nicht).
    exec pvesh get "/nodes/$(hostname -s)/tasks" --typefilter vzdump --source all --limit 40 --output-format json ;;
  tasklog)
    [[ ${#a[@]} -eq 2 ]] || fail "Argumente: tasklog <UPID>"
    [[ "${a[1]}" =~ ^UPID:[A-Za-z0-9._:@-]{10,200}$ ]] || fail "ungültige UPID"
    command -v pvesh >/dev/null 2>&1 || exit 0
    exec pvesh get "/nodes/$(hostname -s)/tasks/${a[1]}/log" --limit 20000 --output-format json ;;
  autosnap)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    echo "schalter: $([[ -e /etc/autosnap.disabled ]] && echo aus || echo an)"
    echo "== wrapper"; cat /usr/local/sbin/autosnap-run 2>/dev/null || true
    echo "== cron"; cat /etc/cron.d/proxmox-autosnap 2>/dev/null || true
    echo "== conf"; cat /etc/autosnap.conf 2>/dev/null || true
    echo "== log"; journalctl -t autosnap -n 40 --no-pager -o short-iso 2>/dev/null || true ;;
  energie)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    dmi() { dmidecode -s "$1" 2>/dev/null | head -n1 || true; }
    echo "== system"
    if command -v dmidecode >/dev/null 2>&1; then
      for k in system-manufacturer system-product-name baseboard-manufacturer baseboard-product-name bios-vendor bios-version bios-release-date processor-version; do echo "$k=$(dmi "$k")"; done
    fi
    echo "cpus=$(nproc 2>/dev/null || echo 1)"
    echo "uptime=$(cut -d' ' -f1 /proc/uptime)"
    echo "== cpufreq"
    c=/sys/devices/system/cpu/cpu0/cpufreq
    for k in scaling_driver scaling_governor energy_performance_preference scaling_available_governors energy_performance_available_preferences; do echo "$k=$(cat "$c/$k" 2>/dev/null || true)"; done
    echo "== cstates"
    # Summe über alle CPUs je Zustand: Name, Anzahl, Zeit in Mikrosekunden
    for st in /sys/devices/system/cpu/cpu0/cpuidle/state*; do
      [[ -d "$st" ]] || continue
      i="${st##*/}"; t=0; u=0
      for f in /sys/devices/system/cpu/cpu*/cpuidle/"$i"; do t=$((t + $(cat "$f/time" 2>/dev/null || echo 0))); u=$((u + $(cat "$f/usage" 2>/dev/null || echo 0))); done
      echo "$i $(cat "$st/name" 2>/dev/null || echo ?) $u $t"
    done
    echo "== aspm"
    echo "policy=$(cat /sys/module/pcie_aspm/parameters/policy 2>/dev/null || true)"
    if [[ -x /usr/local/sbin/pvetools-aspm ]]; then
      echo "installed=yes"; echo "boot=$(systemctl is-enabled pvetools-aspm.service 2>/dev/null || true)"
      sed -n 's/^EXCLUDE=\([0-9a-f:.]*\)$/exclude=\1/p' /etc/pvetools-aspm.conf 2>/dev/null || true
    else echo "installed=no"; fi
    echo "== pci"
    if command -v lspci >/dev/null 2>&1; then
      { lspci -D -vv 2>/dev/null || true; } | grep -E '^[0-9a-f]{4}:|LnkCap:|LnkCtl:' || true
    fi
    echo "== sata"
    for h in /sys/class/scsi_host/host*; do [[ -r "$h/link_power_management_policy" ]] && echo "${h##*/} $(cat "$h/link_power_management_policy")"; done
    true ;;
  aspm-apply)
    need energie
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    [[ -x /usr/local/sbin/pvetools-aspm ]] || fail "pvetools-aspm fehlt (Skript aktualisieren mit Haken Energie)"
    exec /usr/local/sbin/pvetools-aspm apply ;;
  aspm-off)
    need energie
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$ ]] || fail "Argumente: aspm-off <adresse>"
    [[ -x /usr/local/sbin/pvetools-aspm ]] || fail "pvetools-aspm fehlt"
    exec /usr/local/sbin/pvetools-aspm off "${a[1]}" ;;
  aspm-boot)
    need energie
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^(on|off)$ ]] || fail "Argumente: aspm-boot on|off"
    [[ -f /etc/systemd/system/pvetools-aspm.service ]] || fail "pvetools-aspm.service fehlt"
    if [[ "${a[1]}" == on ]]; then systemctl enable pvetools-aspm.service >/dev/null 2>&1; else systemctl disable pvetools-aspm.service >/dev/null 2>&1; fi
    echo "boot=$(systemctl is-enabled pvetools-aspm.service 2>/dev/null || true)" ;;
  aspm-exclude)
    need energie
    [[ ${#a[@]} -eq 2 ]] || fail "Argumente: aspm-exclude <adressen>|none"
    tmp="$(mktemp /etc/pvetools-aspm.conf.XXXXXX)"
    if [[ "${a[1]}" != none ]]; then
      IFS=, read -r -a ex <<< "${a[1]}"
      (( ${#ex[@]} <= 64 )) || fail "zu viele Adressen"
      for x in "${ex[@]}"; do [[ "$x" =~ ^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$ ]] || { rm -f "$tmp"; fail "ungültige Adresse: $x"; }; echo "EXCLUDE=$x" >> "$tmp"; done
    fi
    chmod 0644 "$tmp"; mv "$tmp" /etc/pvetools-aspm.conf
    echo "ok" ;;
  netinfo)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    command -v ip >/dev/null 2>&1 || exit 0
    dev="$( { ip -o route show default 2>/dev/null || true; } | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n1 || true)"
    [[ -n "$dev" ]] || exit 0
    phys="$dev"
    # Bei einer Bridge (vmbr0) die erste echte Netzwerkkarte darunter nehmen: Wake-on-LAN hängt an der Karte.
    if [[ -d "/sys/class/net/$dev/brif" ]]; then
      for p in /sys/class/net/"$dev"/brif/*; do p="${p##*/}"; if [[ -e "/sys/class/net/$p/device" ]]; then phys="$p"; break; fi; done
    fi
    echo "dev=$dev"; echo "phys=$phys"; echo "mac=$(cat "/sys/class/net/$phys/address" 2>/dev/null)"
    if command -v ethtool >/dev/null 2>&1; then echo "wol=$(ethtool "$phys" 2>/dev/null | sed -n 's/^[[:space:]]*Wake-on:[[:space:]]*//p' | head -n1)"; fi ;;
  rechte)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    cat "$RECHTE" 2>/dev/null || true ;;
  snap-run)
    need snapshots
    [[ ${#a[@]} -ge 2 && ${#a[@]} -le 3 ]] || fail "Argumente: snap-run hourly|weekly|monthly [force]"
    [[ "${a[1]}" =~ ^(hourly|weekly|monthly)$ ]] || fail "unbekannte Bezeichnung"
    [[ -z "${a[2]:-}" || "${a[2]}" == "force" ]] || fail "unbekannte Option"
    [[ -x /usr/local/sbin/autosnap-run ]] || fail "autosnap-run fehlt"
    [[ "${a[2]:-}" == "force" ]] && export FORCE=1
    exec flock -n /run/diskmon-snap.lock /usr/local/sbin/autosnap-run "${a[1]}" ;;
  snap-plan)
    need snapshots
    [[ ${#a[@]} -eq 4 ]] || fail "Argumente: snap-plan hourly|daily|weekly|monthly <behalten> <ids>"
    [[ "${a[1]}" =~ ^(hourly|daily|weekly|monthly)$ ]] || fail "unbekannte Bezeichnung"
    [[ "${a[2]}" =~ ^[1-9][0-9]?$ ]] || fail "behalten: erlaubt sind 1 bis 99"
    [[ "${a[3]}" =~ ^[0-9]{3,9}(,[0-9]{3,9}){0,63}$ ]] || fail "ungültige Liste: nur Gast-IDs, mit Komma getrennt"
    [[ -x /usr/local/sbin/autosnap-run ]] || fail "autosnap-run fehlt"
    # Ein älterer Wrapper würde Aufbewahrung und Gäste übergehen und alle Gäste mit dem Tag nehmen.
    grep -q '^# autosnap-run v3' /usr/local/sbin/autosnap-run || fail "autosnap-run ist zu alt für Pläne (Skript aktualisieren mit Haken Snapshots auslösen erlauben)"
    exec flock -n /run/diskmon-snap.lock /usr/local/sbin/autosnap-run "${a[1]}" "${a[2]}" "${a[3]}" ;;
  snap-loeschen)
    need snapshots
    [[ ${#a[@]} -eq 4 && "${a[1]}" =~ ^(lxc|qemu)$ && "${a[2]}" =~ ^[0-9]{3,9}$ ]] || fail "Argumente: snap-loeschen lxc|qemu <id> <name>[,<name>…]"
    # Nur Namen, die autosnap vergibt: von Hand angelegte Snapshots kann dieser Befehl nicht löschen.
    [[ "${a[3]}" =~ ^auto_?(hourly|daily|weekly|monthly)[0-9_T]+(,auto_?(hourly|daily|weekly|monthly)[0-9_T]+){0,49}$ ]] || fail "nur Snapshots von autosnap"
    [[ "${a[1]}" == lxc ]] && tool=pct || tool=qm
    command -v "$tool" >/dev/null 2>&1 || fail "$tool fehlt (kein Proxmox-Host?)"
    exec 9>/run/diskmon-snap.lock
    flock -w 60 9 || fail "Gerade läuft ein Snapshot-Lauf. Bitte später noch einmal."
    IFS=, read -r -a sn <<< "${a[3]}"; rc=0
    for s in "${sn[@]}"; do "$tool" delsnapshot "${a[2]}" "$s" >/dev/null || { echo "nicht gelöscht: $s" >&2; rc=1; }; done
    exit "$rc" ;;
  snap-switch)
    need snapshots
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^(on|off)$ ]] || fail "Argumente: snap-switch on|off"
    if [[ "${a[1]}" == "off" ]]; then touch /etc/autosnap.disabled; else rm -f /etc/autosnap.disabled; fi
    echo "schalter: $([[ -e /etc/autosnap.disabled ]] && echo aus || echo an)" ;;
  snap-conf)
    need snapshots
    [[ ${#a[@]} -eq 6 ]] || fail "Argumente: snap-conf <stündlich> <wöchentlich> <monatlich> <pausentag> <monatstag>"
    for i in 1 2 3 4 5; do [[ "${a[$i]}" =~ ^[0-9]{1,2}$ ]] || fail "keine Zahl: ${a[$i]}"; done
    kh=$((10#${a[1]})); kw=$((10#${a[2]})); km=$((10#${a[3]})); pd=$((10#${a[4]})); md=$((10#${a[5]}))
    (( kh >= 1 && kh <= 99 )) || fail "stündlich: erlaubt sind 1 bis 99"
    (( kw >= 1 && kw <= 52 )) || fail "wöchentlich: erlaubt sind 1 bis 52"
    (( km >= 1 && km <= 36 )) || fail "monatlich: erlaubt sind 1 bis 36"
    (( pd >= 0 && pd <= 7 )) || fail "pausentag: erlaubt sind 0 (keiner) oder 1 bis 7"
    (( md >= 1 && md <= 28 )) || fail "monatstag: erlaubt sind 1 bis 28"
    # Auswahl (Tag, nur laufende) bleibt, wie sie ist; nur die Werte aus dem Befehl werden neu gesetzt.
    tag="autosnap"; onlyrun=0
    if [[ -r /etc/autosnap.conf ]]; then
      t="$(sed -n 's/^TAG=\([A-Za-z0-9_-]\{1,32\}\)$/\1/p' /etc/autosnap.conf | head -1)"; [[ -n "$t" ]] && tag="$t"
      o="$(sed -n 's/^ONLY_RUNNING=\([01]\)$/\1/p' /etc/autosnap.conf | head -1)"; [[ -n "$o" ]] && onlyrun="$o"
    fi
    tmp="$(mktemp /etc/autosnap.conf.XXXXXX)"
    printf 'KEEP_HOURLY=%s\nKEEP_WEEKLY=%s\nKEEP_MONTHLY=%s\nPAUSE_DAY=%s\nMONTHLY_DAY=%s\nTAG=%s\nONLY_RUNNING=%s\n' "$kh" "$kw" "$km" "$pd" "$md" "$tag" "$onlyrun" > "$tmp"
    chmod 0644 "$tmp"; mv "$tmp" /etc/autosnap.conf
    cat /etc/autosnap.conf ;;
  snap-dryrun)
    need snapshots
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^(hourly|weekly|monthly)$ ]] || fail "Argumente: snap-dryrun hourly|weekly|monthly"
    [[ -x /usr/local/sbin/autosnap-run ]] || fail "autosnap-run fehlt"
    grep -q '^# autosnap-run v[0-9]' /usr/local/sbin/autosnap-run || fail "autosnap-run ist noch nicht die verwaltete Version (Skript aktualisieren mit Haken Snapshots auslösen erlauben)"
    export DRYRUN=1 FORCE=1
    exec flock -n /run/diskmon-snap.lock /usr/local/sbin/autosnap-run "${a[1]}" ;;
  storage-status)
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^[A-Za-z0-9_-]{1,32}$ ]] || fail "Argumente: storage-status <name>"
    command -v pvesm >/dev/null 2>&1 || exit 0
    pvesm status --storage "${a[1]}" 2>&1 || true ;;
  backup-start)
    need backup-starten
    [[ ${#a[@]} -ge 3 && ${#a[@]} -le 4 ]] || fail "Argumente: backup-start <speicher> all|exclude <ids>|only <ids>"
    [[ "${a[1]}" =~ ^[A-Za-z0-9_-]{1,32}$ ]] || fail "ungültiger Speichername"
    command -v vzdump >/dev/null 2>&1 || fail "vzdump fehlt (kein Proxmox-Host?)"
    ids_ok() { [[ "$1" =~ ^[0-9]{3,9}(,[0-9]{3,9}){0,63}$ ]] || fail "ungültige Liste: nur Gast-IDs, mit Komma getrennt"; }
    # Notiz an jedem Backup: der Name des Gastes (im PBS als Kommentar sichtbar, damit man später weiß, was in der ID lief).
    base=(--storage "${a[1]}" --mode snapshot --compress zstd --notes-template "{{guestname}}")
    case "${a[2]}" in
      all)     [[ ${#a[@]} -eq 3 ]] || fail "all hat kein weiteres Argument"; cmd=(vzdump --all 1 "${base[@]}") ;;
      exclude) [[ ${#a[@]} -eq 4 ]] || fail "exclude braucht eine Liste"; ids_ok "${a[3]}"; cmd=(vzdump --all 1 --exclude "${a[3]}" "${base[@]}") ;;
      only)    [[ ${#a[@]} -eq 4 ]] || fail "only braucht eine Liste"; ids_ok "${a[3]}"; IFS=, read -r -a vm <<< "${a[3]}"; cmd=(vzdump "${vm[@]}" "${base[@]}") ;;
      *) fail "unbekannte Auswahl" ;;
    esac
    # Fester Dienstname: ein zweiter Start schlägt fehl, solange der erste noch läuft.
    exec systemd-run --quiet --collect --unit=pvetools-vzdump --description="pve-tools: vzdump" "${cmd[@]}" ;;
  poweroff)
    need herunterfahren
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    systemd-run --quiet --collect --unit=pvetools-poweroff --on-active=20s systemctl poweroff
    echo "Herunterfahren in 20 Sekunden" ;;
  snap-cron)
    need snapshots
    [[ ${#a[@]} -eq 2 && "${a[1]}" =~ ^(on|off|status)$ ]] || fail "Argumente: snap-cron on|off|status"
    # Dateien mit Punkt im Namen ignoriert cron: so ist "aus" reversibel, ohne etwas zu löschen.
    c=/etc/cron.d/proxmox-autosnap; d=/etc/cron.d/proxmox-autosnap.tool-aus
    case "${a[1]}" in
      off) [[ -e "$c" ]] && mv "$c" "$d" ;;
      on)  [[ -e "$d" ]] && mv "$d" "$c" ;;
    esac
    echo "cron: $([[ -e "$c" ]] && echo an || { [[ -e "$d" ]] && echo vom-tool-aus || echo fehlt; })" ;;
  kernel)
    [[ ${#a[@]} -eq 1 ]] || fail "zu viele Argumente"
    # Nur Zeilen zu ATA-Bus-/Link-Fehlern und NVMe-Resets, höchstens 300. Kein Zugriff auf andere Logs.
    { journalctl -k --since "-48 hours" --no-pager -o short-iso 2>/dev/null || true; } \
      | { grep -E 'ata[0-9]+(\.[0-9]+)?: .*(ATA bus error|failed command|frozen|hard resetting|link up 1\.5 Gbps|link up 3\.0 Gbps|SError)|nvme[0-9]+: .*(reset|timeout|controller is down)' || true; } \
      | tail -n 300 ;;
  *) fail "unbekannter Befehl" ;;
esac
