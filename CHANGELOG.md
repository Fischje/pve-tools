# Changelog

Neueste Version oben. Die Oberfläche liest die Versionsnummer und die letzten Einträge aus dieser Datei.
Bei jeder Auslieferung die dritte Stelle hochzählen und hier einen Eintrag ergänzen (siehe `CLAUDE.md`).

## 0.6.28 – 2026-12-22
- Neues, ruhigeres Aussehen: Graublau statt Blau, kein Leuchten mehr an Schrift, Punkten und Balken. Grün, Gelb, Orange und Rot bleiben gut erkennbar, sind aber gedämpfter.
- Kästchen, Knöpfe und Schilder haben nur noch leicht gerundete Ecken.
- Am Monitor nutzt die Seite jetzt die volle Breite des Browserfensters. Diagramme werden dabei breiter, ihre Schrift bleibt gleich groß.
- Am Handy passen die Tabelle „Ergebnisse“ und lange Werte jetzt in die Breite. Die Diagramme sind dort besser lesbar.
- Auf den Hosts ist nichts zu tun.

## 0.6.27 – 2026-12-22
- Snapshot-Pläne: VMs mit dem Tag „autosnap“ bekommen jetzt auf allen Hosts den Standard-Plan, genau wie CTs. Bisher galt er auf Hosts, die nur laufende Gäste sichern, nur für CTs.
- In der Gästeliste steht bei CTs und VMs ohne Plan jetzt deutlich, dass sie nicht gesichert werden und warum.
- Nach jedem Lauf sieht das Tool auf dem Host nach, ob die Snapshots wirklich entstanden sind. Fehlt einer, steht das oben unter „Zustand“ und in den Ereignissen. Bisher stand dort auch dann „ausgelöst“, wenn Proxmox den Snapshot abgelehnt hat.
- Auf den Hosts ist nichts zu tun.

## 0.6.26 – 2026-12-22
- Backups & Snapshots, Reiter „Snapshots“: Neu sind Snapshot-Pläne. Ein Plan hat vier Stufen (stündlich, täglich, wöchentlich, monatlich). Jede schaltest du einzeln ein und legst fest, wann sie läuft und wie viele Snapshots bleiben. Stündlich geht auch als „alle 2, 3, 4, 6, 8 oder 12 Stunden“.
- Zum Start gibt es drei Pläne: „Intensiv“ (stündlich, täglich, wöchentlich), „Normal“ (täglich, wöchentlich) und „Sparsam“ (nur wöchentlich). Du kannst sie ändern, umbenennen und eigene anlegen. Sie gelten für alle Hosts.
- „Intensiv“ ist der Standard für alle Gäste mit dem Tag „autosnap“. In der Gästeliste gibst du einzelnen oder mehreren Gästen zugleich einen anderen Plan, einen eigenen oder „Kein Snapshot“. Das geht auch für Gäste ohne den Tag und für VMs.
- Hat der neue Plan eines Gastes eine Stufe nicht mehr, fragt das Tool, ob es deren Snapshots löschen soll. Was übrig bleibt, steht unter „Übrige Snapshots“. In „Intensiv“ ist monatlich aus, deshalb stehen dort anfangs die bisherigen monatlichen Snapshots.
- Verpasste tägliche Läufe holt das Tool nach, sobald der Host läuft. Der Pausentag gilt weiter je Host für alle Pläne.
- Auf den Hosts ist „Skript aktualisieren“ nötig (Reiter „Hosts einrichten“, der Haken „Snapshots auslösen erlauben“ muss gesetzt bleiben). Bis dahin läuft dort die bisherige Planung weiter.

## 0.6.25 – 2026-12-22
- Der Hintergrund bewegt sich deutlich langsamer und ist noch dunkler, fast schwarz. Das Gitter leuchtet etwas schwächer.

## 0.6.24 – 2026-12-22
- Übrig gebliebene Platte löschen: Hatte die gelöschte VM ein eigenes Software-RAID auf der Platte, bindet der Host es beim Start manchmal von selbst ein (als „md126“, „md127“ …). Die Platte galt dann als belegt. Jetzt löst der Host solche RAIDs vor dem Löschen selbst.
- Das passiert nur, wenn das RAID ausschließlich auf dieser einen Platte liegt und nichts es benutzt. Sonst wird nichts gelöscht, und das Tool nennt den Grund.
- Auf den Hosts ist „Skript aktualisieren“ nötig (Reiter „Hosts einrichten“). Die Haken bleiben, wie sie sind.

## 0.6.23 – 2026-12-22
- Übrig gebliebene Platte löschen: Ist die Platte noch belegt („dataset is busy“), nennt das Tool jetzt den Grund, z. B. eine noch laufende VM oder ein Gerät auf dem Host, das sie benutzt. Das prüft es, bevor es etwas löscht. So bleiben auch die Snapshots erhalten, wenn die Platte noch benutzt wird.
- Ist die Platte nur für einen Moment belegt, versucht es der Host einige Sekunden lang erneut.
- Auf den Hosts ist „Skript aktualisieren“ nötig (Reiter „Hosts einrichten“). Die Haken bleiben, wie sie sind.

## 0.6.22 – 2026-12-22
- Backups & Snapshots, Reiter „Snapshots“: Unter „Verwaiste Snapshots und Platten“ kannst du jetzt auch die übrig gebliebene Platte eines gelöschten CTs oder einer VM löschen, samt allen Snapshots darauf. Zur Bestätigung gibst du die Nummer des Gastes ein.
- Platten ohne Snapshots stehen jetzt auch in der Liste, mit dem Platz, den sie belegen.
- Auf den Hosts ist „Skript aktualisieren“ nötig (Reiter „Hosts einrichten“). Zum Löschen von Platten dort den neuen Haken „Übrig gebliebene Platten löschen erlauben“ setzen. Der Host prüft auch hier vor jedem Löschen selbst, dass keine CT und keine VM die Platte mehr benutzt.

## 0.6.21 – 2026-12-22
- Backups & Snapshots, Reiter „Snapshots“: Neuer Abschnitt „Verwaiste Snapshots“. Er zeigt Snapshots von CTs und VMs, die es nicht mehr gibt, mit Alter und belegtem Platz. Du kannst sie einzeln oder zusammen auswählen und löschen. Vorausgewählt ist nichts.
- Gesucht wird bei jeder Abfrage (etwa stündlich) oder mit „Neu suchen“, auf den ZFS-Speichern von Proxmox. Die übrig gebliebene Platte selbst löscht das Tool nicht.
- Gibt es die Nummer noch auf einem anderen Host, steht ein Hinweis dabei, weil die Platte dann eine Kopie von dort sein kann.
- Auf den Hosts ist „Skript aktualisieren“ nötig (Reiter „Hosts einrichten“). Zum Löschen dort den neuen Haken „Verwaiste Snapshots löschen erlauben“ setzen. Der Host prüft vor jedem Löschen selbst, dass es den Gast wirklich nicht mehr gibt.

## 0.6.20 – 2026-12-19
- Snapshot-Verlauf: Er war direkt nach dem Update leer, bis das Tool die Snapshots das nächste Mal abfragte (bis zu einer Stunde). Jetzt stehen die schon bekannten Snapshots sofort drin.

## 0.6.19 – 2026-12-19
- Backups & Snapshots, Reiter „Snapshots“: Neuer Abschnitt „Verlauf“. Er zeigt für die letzten 30 Tage jeden Snapshot-Lauf (stündlich, wöchentlich, monatlich oder von Hand) mit den CTs und VMs, die dabei gesnapshottet wurden. Mit einem Klick auf den Lauf siehst du die Gäste einzeln und ob der Snapshot noch vorhanden ist oder wann er gelöscht wurde.
- Das Tool merkt sich dafür jeden Snapshot, den es sieht, auch wenn autosnap ihn später wieder löscht. Der Verlauf füllt sich also ab diesem Update nach und nach.
- Fehlt bei einem Lauf ein Gast mit dem Tag „autosnap“, steht das beim Lauf („nicht dabei“). Oben lässt sich nach der Art des Laufs filtern.

## 0.6.18 – 2026-12-13
- PBS ein- und ausschalten: Nach „PBS einschalten“ oder „PBS herunterfahren“ schaut das Tool jetzt alle 15 Sekunden nach, bis der PBS wirklich an bzw. aus ist (beim Einschalten bis zu 8 Minuten, beim Herunterfahren bis zu 3 Minuten). Die Seite zeigt den neuen Zustand dann von selbst, „Jetzt abfragen“ ist nicht mehr nötig. Das gilt auch für das automatische Einschalten am Backup-Tag und das Herunterfahren nach dem Backup-Lauf.
- Während des Wartens steht beim Host „fährt hoch …“ bzw. „fährt herunter …“, und die Seite lädt alle 5 statt alle 20 Sekunden neu.

## 0.6.17 – 2026-12-09
- Hosts im Detail: Kann der PBS nicht per Knopf heruntergefahren werden, steht jetzt sichtbar darunter, warum. Meist fehlt das Recht „Herunterfahren“, und der Knopf „Recht freigeben“ führt direkt zu „Skript aktualisieren“. Bisher war der Knopf nur ausgegraut.
- Die Hinweise zum Ausschalten des PBS verweisen jetzt auf „Hosts im Detail“ statt auf „Backups & Snapshots“.

## 0.6.16 – 2026-12-09
- Hosts im Detail: Das Menü links ist aufgeräumt. Es zeigt nur die Hosts, aufgeklappt ist nur der gewählte. Die Platten-Liste darin ist eingeklappt und lässt sich mit „Platten“ aufklappen. Ein farbiger Punkt zeigt, ob eine Platte auffällig ist.
- Hosts im Detail: Beim PBS steht oben neben „Jetzt abfragen“ ein Knopf „PBS einschalten (Magic Packet)“ bzw. „PBS herunterfahren“, je nachdem, ob er läuft.
- Backups & Snapshots: Dort gibt es diese Knöpfe nicht mehr, nur noch den Zustand des PBS und einen Verweis zu „Hosts im Detail“.

## 0.6.15 – 2026-12-09
- Hosts im Detail: Jeder ZFS-Pool hat jetzt einen Knopf „Scrub starten“, im Reiter „ZFS-Pools“ und in der Pool-Tabelle auf dem Überblick. Während der Scrub läuft, siehst du den Fortschritt und kannst ihn mit „Scrub abbrechen“ beenden. Läuft gerade ein Resilver, gibt es keinen Knopf.
- Solange ein Scrub läuft, startet das Tool wie bisher keine Plattentests, damit sich beide nicht ausbremsen.
- Auf den Hosts ist „Skript aktualisieren“ nötig (Reiter „Hosts einrichten“), sonst ist der Knopf ausgegraut.

## 0.6.14 – 2026-12-04
- Festplatten werden jetzt mit der Ausfallstatistik von Backblaze verglichen, so wie bei Scrutiny. Backblaze betreibt Hunderttausende Platten und veröffentlicht, welche ausfallen. Daraus ist bekannt, wie oft Platten mit z. B. 20 umgelagerten Sektoren innerhalb eines Jahres kaputtgehen (rund 21 %, unauffällige Platten etwa 2,5 %).
- Im Detailfenster jeder HDD gibt es den neuen Abschnitt „Vergleich mit Backblaze“: je Fehlerzähler dein Wert, die Ausfallwahrscheinlichkeit für ein Jahr und wie viel höher sie als bei einer unauffälligen Platte ist.
- Liegt das Risiko bei 10 % oder mehr im Jahr, steht die Platte auf „Beobachten“, ab 20 % auf „Bald tauschen“, mit eigenem Befund. Übertragungsfehler (CRC) werden nur angezeigt, weil sie meist am Kabel liegen. SSD und NVMe werden nicht verglichen.

## 0.6.13 – 2026-11-23
- Backup-Tag: Fährt der PBS nach dem geplanten Lauf am selben Tag erneut hoch, sichert das Tool nicht noch einmal und fährt ihn auch nicht wieder herunter. Er bleibt an, bis du ihn ausschaltest. Bisher hätte jedes erneute Einschalten einen weiteren Lauf mit Herunterfahren ausgelöst.

## 0.6.12 – 2026-11-23
- Am Snapshot-Pausentag (z. B. Backup-Montag) zeigten „Läuft gerade“ und der Reiter „Snapshots“ trotzdem einen nächsten stündlichen Snapshot für heute an. Es wurde aber keiner gemacht, nur die Anzeige war falsch. Jetzt steht dort der richtige Zeitpunkt am Folgetag.

## 0.6.11 – 2026-11-23
- Übersicht: neuer Bereich „Läuft gerade“ ganz oben. Er zeigt laufende Backup-Läufe, Backups auf den Hosts, Snapshot-Läufe und Plattentests, mit Fortschritt. Ein Klick öffnet die Einzelheiten. Läuft nichts, steht dort, was als Nächstes geplant ist.
- Die Meldung oben („… brauchen Aufmerksamkeit“) ist anklickbar. Bei einer betroffenen Platte springt sie direkt hin, bei mehreren öffnet sie eine Liste mit Grund, z. B. „Nicht korrigierbare Lesefehler“.
- Zustände wie „Beobachten“ oder „Bald tauschen“ in Tabellen und Karten sind anklickbar und springen zur Platte bzw. zum Pool mit dem Befund. „Gesamtzustand“ auf der Host-Seite springt zum schlimmsten Befund.
- Das Seitenmenü auf „Hosts im Detail“ bleibt beim Scrollen sichtbar.

## 0.6.10 – 2026-11-23
- Hintergrund dunkler, Laser-Gitter etwas zurückhaltender.
- Tabellen unter „Energie“: Überschriften der Zahlenspalten stehen jetzt rechtsbündig über den Zahlen, mehr Abstand zur Spalte danach.

## 0.6.9 – 2026-11-21
- Neuer Look im Stil der 80er (Synth-Pop): Neonfarben Gelb, Grün und Blau auf dunklem Grund, im Hintergrund ein schwaches Laser-Gitter, das langsam wandert.
- Schriften Afacad Flux (Überschriften, Kennzahlen) und Miranda Sans (Text); sie werden vom Tool selbst geladen, nicht aus dem Internet.
- Wer in den Systemeinstellungen „Bewegung reduzieren“ eingeschaltet hat, sieht das Gitter still.
- Einige Abstände und Feldbreiten wurden vom Browser bisher ignoriert und stimmen jetzt.

## 0.6.8 – 2026-11-21
- Stromverbrauch mit Tasmota-Steckdosen: jede Minute gelesen, Verbrauch jetzt, heute, Ø 7 Tage, Hochrechnung aufs Jahr in kWh und Euro.
- Verlauf der letzten 24 Stunden je Steckdose und Verbrauch je Tag der letzten 30 Tage.
- „Was hat eine Änderung gebracht?“: mittlere Leistung 24 Stunden vor und nach jeder Energie-Änderung (z. B. ASPM eingeschaltet).
- Steckdosen im Reiter „Energie“ einrichten, mit Knopf „Testen“; ein Web-Passwort von Tasmota wird gespeichert, aber nie angezeigt.

## 0.6.7 – 2026-11-21
- Neuer Reiter „Energie“: je Host Mainboard, BIOS, CPU-Regelung, wie viel Zeit die CPU in sparsamen Zuständen (C-States) verbringt, ASPM je PCIe-Gerät und SATA-Stromsparen, dazu Hinweise und eine BIOS-Checkliste.
- ASPM einschalten nach dem Vorbild von AutoASPM (pvetools-aspm): für alle geeigneten Geräte, mit Ausnahmeliste, Ausschalten je Gerät und auf Wunsch bei jedem Start.
- Dafür Prüfskript Version 13 und das neue Recht „Energie-Einstellungen erlauben“ (Hosts einrichten, Skript aktualisieren).

## 0.6.6 – 2026-11-16
- Jedes Backup bekommt den Namen des Gastes als Notiz. Im PBS steht er in der Spalte „Comment“, so weiß man später, was hinter einer ID steckte.
- Dafür ist das Prüfskript Version 12 nötig: auf router und pve „Skript aktualisieren“.

## 0.6.5 – 2026-11-16
- „PBS herunterfahren“ wird abgelehnt, solange auf einem Host ein Backup läuft, auch eines, das das Tool nicht selbst gestartet hat.
- Kann das Tool das bei einem Host nicht prüfen (älteres Prüfskript), fragt es vor dem Herunterfahren noch einmal nach.

## 0.6.4 – 2026-11-16
- Backup-Lauf: Das Tool sieht jetzt auch das gerade laufende Backup auf einem Host. Bisher erschien es erst nach dem Ende, und das Tool meldete nach 10 Minuten „keine Backup-Aufgabe“.
- Dafür ist das Prüfskript Version 11 nötig: auf router und pve „Skript aktualisieren“. Der Trockenlauf warnt, solange ein Host noch eine ältere Version hat.

## 0.6.3 – 2026-11-16
- Versionsnummer oben auf der Seite; ein Klick darauf zeigt die letzten Änderungen.

## 0.6.2 – 2026-11-16
- Backup-Lauf: Gast-Listen mit Komma (z. B. die Ausschlussliste von pve) werden vom Prüfskript angenommen (Prüfskript Version 10).
- Klarer Hinweis, wenn ein Host für die Auswahl von Gästen ein neueres Prüfskript braucht. Der Trockenlauf meldet das schon vorher.

## 0.6.1 – 2026-11-05
- Hosts der Art „manuell“: Das Tagesende gilt nur für Tests. Die Hinweise sagen nicht mehr, der Host schalte sich selbst ab.

## 0.6.0 – 2026-11-05
- Das Tool steuert die Backup-Läufe immer (keine Betriebsart „beobachten“ mehr).
- Backup-Tage einstellbar (Voreinstellung Montag). Nur nach dem geplanten Lauf an einem Backup-Tag wird der PBS heruntergefahren.
- „Jetzt Backup starten …“ mit Auswahl der Hosts und Gäste; danach bleibt der PBS an.
- PBS ein- und ausschalten: Wake-on-LAN (auch automatisch an Backup-Tagen) und sauberes Herunterfahren per Knopf.

## 0.5.1 – 2026-11-05
- Kennzahl-Kästen sind anklickbar und führen zur passenden Detailansicht.
- Neue Namen im LXC (/opt/pve-tools, Dienst pve-tools) mit einmaligem Umzugsskript.
- Startseite ohne die Balken „Tage seit dem letzten Test“.

## 0.5.0 – 2026-11-04
- Oberfläche neu aufgeteilt: Unterreiter statt langer Seiten, große Klappbereiche, die offen bleiben.
- Keine automatische Aktualisierung, während in einem Formular etwas geändert wird.
- Füllstand der ZFS-Pools je Host auf der Startseite.

## 0.4.0 – 2026-11-02
- Snapshots löst das Tool selbst aus (statt Cron auf dem Host), mit Planung, Aufbewahrung und Probelauf.
- Backup-Lauf durch das Tool: Host für Host, Warten über die Aufgabenliste, Herunterfahren des PBS nur bei Erfolg.
- Erkennung von Verbindungsfehlern (steigender CRC-Zähler, Kernel-Meldungen zu SATA/NVMe) mit Mail.

## 0.3.0 – 2026-11-02
- Backups und Snapshots: Gäste, Snapshot-Stand, Backup-Läufe mit Ergebnis je Gast und Ursache bei Fehlern.

## 0.2.0 – 2026-11-02
- E-Mail-Benachrichtigung, Statistiken, Abfragerhythmus einstellbar.
- Automatischer Abgleich mit GitHub alle 5 Minuten, mit Tests und Rückfall bei Fehlern.

## 0.1.0 – 2026-11-01
- Erste Version: Zustand der Platten (HDD, SATA-SSD, NVMe) und ZFS-Pools, Selbsttests nach Zeitplan, Einrichtung der Hosts in der Oberfläche.
