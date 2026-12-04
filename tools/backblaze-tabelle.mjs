// Erzeugt src/backblaze-daten.json: beobachtete Ausfallraten je SMART-Wert aus den Backblaze-Daten.
// Quelle ist die fertige Tabelle aus Scrutiny (MIT-Lizenz), die dort aus den öffentlichen
// Backblaze-Plattendaten berechnet wurde. Es werden also keine Backblaze-Rohdaten geladen.
//
// Aufruf (nur bei Bedarf, z. B. wenn Scrutiny die Tabelle aktualisiert):
//   node tools/backblaze-tabelle.mjs              lädt die Datei von GitHub
//   node tools/backblaze-tabelle.mjs <datei.go>   liest eine schon geladene Datei
import fs from 'node:fs';

const QUELLE_URL = 'https://raw.githubusercontent.com/AnalogJ/scrutiny/master/webapp/backend/pkg/thresholds/ata_attribute_metadata.go';
const ZIEL = new URL('../src/backblaze-daten.json', import.meta.url);

// Nur Fehlerzähler, deren Rohwert bei allen Herstellern dasselbe bedeutet. Bewusst weggelassen:
// 3/184/195 (normierte Werte, je Hersteller verschieden), 4/192 (Start- und Parkvorgänge: Backblaze-Platten
// laufen rund um die Uhr, ein Server, der nachts ausgeht, hätte dort sofort „auffällige“ Werte).
const AUSWAHL = {
  5: { name: 'Umgelagerte Sektoren', wirkung: 'stark' },
  10: { name: 'Anlauf-Wiederholungen', wirkung: 'stark' },
  11: { name: 'Kalibrier-Wiederholungen', wirkung: 'schwach' },
  183: { name: 'SATA-Geschwindigkeit herabgesetzt', wirkung: 'schwach' },
  187: { name: 'Nicht korrigierbare Lesefehler', wirkung: 'stark' },
  188: { name: 'Befehls-Zeitüberschreitungen', wirkung: 'stark' },
  189: { name: 'Schreibkopf zu hoch (High Fly Writes)', wirkung: 'schwach' },
  196: { name: 'Umlagerungs-Ereignisse', wirkung: 'stark' },
  197: { name: 'Wartende Sektoren', wirkung: 'stark' },
  198: { name: 'Nicht lesbare Sektoren', wirkung: 'stark' },
  // CRC-Fehler entstehen meist an Kabel oder Backplane: nur anzeigen, nicht bewerten.
  199: { name: 'Übertragungsfehler (CRC)', wirkung: 'anzeige' },
};

const src = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : await (await fetch(QUELLE_URL)).text();
const lizenz = src.includes('package thresholds') ? 'MIT, Copyright (c) 2020 Jason Kulatunga (Scrutiny)' : null;
if (!lizenz) throw new Error('Unerwarteter Inhalt, keine Scrutiny-Tabelle');

const attribute = {};
const starts = [...src.matchAll(/^\t(\d+): \{$/gm)].map((m) => [Number(m[1]), m.index]);
for (let i = 0; i < starts.length; i++) {
  const [id, start] = starts[i];
  if (!AUSWAHL[id]) continue;
  const block = src.slice(start, starts[i + 1]?.[1] ?? src.length);
  const typ = block.match(/DisplayType: AtaSmartAttributeDisplayType(\w+)/)?.[1];
  if (typ !== 'Raw' && typ !== 'Transformed') throw new Error(`Attribut ${id}: unerwarteter Typ ${typ}`);
  const bereiche = [...block.matchAll(/Low:\s+(\d+),[\s\S]*?High:\s+(\d+),[\s\S]*?AnnualFailureRate: ([\d.e-]+),\s*ErrorInterval:\s+\[\]float64\{([\d.e-]+), ([\d.e-]+)\}/g)]
    .map((m) => ({ von: Number(m[1]), bis: Number(m[2]), afr: round(m[3]), spanne: [round(m[4]), round(m[5])] }));
  if (!bereiche.length) throw new Error(`Attribut ${id}: keine Bereiche gefunden`);
  attribute[id] = { ...AUSWAHL[id], bereiche };
}
const fehlend = Object.keys(AUSWAHL).filter((id) => !attribute[id]);
if (fehlend.length) throw new Error(`Nicht gefunden: ${fehlend.join(', ')}`);

const daten = {
  hinweis: 'Erzeugt mit tools/backblaze-tabelle.mjs. afr = beobachtete jährliche Ausfallrate (0,1 = 10 % je Jahr), spanne = Unsicherheitsbereich.',
  quelle: 'Backblaze Drive Stats, ausgewertet von Scrutiny (github.com/AnalogJ/scrutiny)',
  lizenz,
  stand: new Date().toISOString().slice(0, 10),
  attribute,
};
fs.writeFileSync(ZIEL, `${JSON.stringify(daten, null, 1)}\n`);
console.log(`${Object.keys(attribute).length} Attribute geschrieben nach ${ZIEL.pathname}`);

function round(s) { return Math.round(Number(s) * 10000) / 10000; }
