// Vergleich einer Festplatte mit den Ausfallraten, die Backblaze in seinen Rechenzentren beobachtet hat.
// Für jeden Fehlerzähler (z. B. umgelagerte Sektoren) steht in src/backblaze-daten.json, wie viele Platten
// mit einem Wert in diesem Bereich pro Jahr ausgefallen sind. So macht es auch Scrutiny.
// Gilt nur für HDDs: Die Backblaze-Daten stammen fast nur von Festplatten.
import fs from 'node:fs';

const DATEN = JSON.parse(fs.readFileSync(new URL('./backblaze-daten.json', import.meta.url), 'utf8'));
export const BACKBLAZE_QUELLE = { quelle: DATEN.quelle, lizenz: DATEN.lizenz, stand: DATEN.stand };

/**
 * Rohwert so aufbereiten, wie er in der Tabelle steht.
 * 188 (Befehls-Zeitüberschreitungen) ist bei Seagate ein gepacktes Feld („0 0 3“): gezählt wird der letzte Teil.
 */
export function wertFuer(id, attr) {
  if (Number(id) === 188 && attr.rawString) {
    const teile = String(attr.rawString).trim().split(/\s+/);
    if (teile.length === 3 && teile.every((t) => /^\d+$/.test(t))) {
      const [a, b, c] = teile.map(Number);
      if (c >= b && b >= a) return c;
    }
  }
  return attr.raw;
}

/** Bereich finden. Werte über dem höchsten Bereich zählen zum höchsten (bei diesen Zählern gilt: mehr ist schlechter). */
export function bereichFuer(bereiche, wert) {
  const b = bereiche.find((x) => wert >= x.von && wert <= x.bis);
  if (b) return { ...b, darueber: false };
  const letzter = bereiche.at(-1);
  return wert > letzter.bis ? { ...letzter, darueber: true } : null;
}

/** Jährliche Ausfallrate in Wahrscheinlichkeit für die nächsten 12 Monate (bei gleichbleibendem Risiko). */
export const prozentInEinemJahr = (afr) => Math.round((1 - Math.exp(-afr)) * 1000) / 10;
/** Nach wie vielen Monaten wäre bei diesem Risiko die Hälfte solcher Platten ausgefallen? */
export const halbwertMonate = (afr) => (afr > 0 ? Math.round((Math.log(2) / afr) * 12) : null);

/**
 * @param {object} disk Ergebnis von normalize()
 * @returns {null|{werte: object[], hoechster: object|null, level: string, normal: number}}
 *   werte: je Zähler mit Wert, Bereich, Ausfallrate und Faktor gegenüber Platten mit Wert 0.
 *   hoechster: der Zähler mit dem höchsten Risiko (nur bewertete Zähler).
 */
export function vergleicheMitBackblaze(disk) {
  if (disk?.kind !== 'hdd' || !disk.attrs) return null;
  const werte = [];
  for (const [id, info] of Object.entries(DATEN.attribute)) {
    const attr = disk.attrs[id];
    if (!attr) continue;
    const wert = wertFuer(id, attr);
    if (wert == null || !Number.isFinite(Number(wert))) continue;
    const bereich = bereichFuer(info.bereiche, Number(wert));
    if (!bereich) continue;
    const null0 = info.bereiche.find((x) => x.von === 0)?.afr ?? null;
    werte.push({
      id: Number(id), name: info.name, wirkung: info.wirkung, wert: Number(wert),
      bereich: { von: bereich.von, bis: bereich.bis, darueber: bereich.darueber },
      afr: bereich.afr, spanne: bereich.spanne, imJahr: prozentInEinemJahr(bereich.afr),
      spanneImJahr: bereich.spanne.map(prozentInEinemJahr),
      faktor: null0 && Number(wert) > 0 ? Math.round((bereich.afr / null0) * 10) / 10 : null,
      level: stufe(info.wirkung, bereich.afr),
    });
  }
  if (!werte.length) return null;
  const bewertet = werte.filter((w) => w.wirkung !== 'anzeige');
  const hoechster = bewertet.reduce((a, w) => (!a || w.afr > a.afr ? w : a), null);
  const rang = ['ok', 'watch', 'replace'];
  const level = bewertet.reduce((a, w) => (rang.indexOf(w.level) > rang.indexOf(a) ? w.level : a), 'ok');
  // Vergleichswert: Platten ohne umgelagerte Sektoren (Zeile „0“ von Attribut 5), rund 2,5 % pro Jahr.
  const normal = DATEN.attribute[5].bereiche[0].afr;
  return { werte, hoechster, level, normal, normalImJahr: prozentInEinemJahr(normal) };
}

/**
 * Stufe nach Scrutiny-Vorbild, aber vorsichtiger: Die Statistik allein macht eine Platte nie „Kritisch“.
 * Starke Zähler: ab 10 % Ausfallrate Beobachten, ab 20 % Bald tauschen. Schwache: ab 20 % Beobachten.
 */
function stufe(wirkung, afr) {
  if (wirkung === 'stark') return afr >= 0.2 ? 'replace' : afr >= 0.1 ? 'watch' : 'ok';
  if (wirkung === 'schwach') return afr >= 0.2 ? 'watch' : 'ok';
  return 'ok';
}

const pz = (x) => `${String(x).replace('.', ',')} %`;

/** Befund für die Bewertung, oder null, wenn alle Werte im üblichen Rahmen liegen. */
export function backblazeBefund(vergleich) {
  if (!vergleich || vergleich.level === 'ok') return null;
  const auffaellig = vergleich.werte.filter((w) => w.level !== 'ok').sort((a, b) => b.afr - a.afr);
  const h = auffaellig[0];
  const liste = auffaellig.map((w) => `${w.name} ${w.wert}${w.bereich.darueber ? ' (über dem höchsten Bereich der Statistik)' : ''}: ${pz(w.imJahr)}`).join('; ');
  const monate = halbwertMonate(h.afr);
  const zeit = monate != null && monate <= 60 ? ` Grob gerechnet war die Hälfte solcher Platten nach etwa ${monate < 24 ? `${monate} Monaten` : `${String(Math.round(monate / 12 * 10) / 10).replace('.', ',')} Jahren`} ausgefallen.` : '';
  return {
    level: vergleich.level, code: 'backblaze',
    title: `Laut Backblaze-Statistik erhöhtes Ausfallrisiko (${pz(h.imJahr)} im Jahr)`,
    text: `Von Platten mit solchen Werten fielen bei Backblaze innerhalb eines Jahres etwa ${pz(h.imJahr)} aus, bei unauffälligen Platten sind es ${pz(vergleich.normalImJahr)}. Betroffen: ${liste}.${zeit} Das ist eine Wahrscheinlichkeit aus vielen tausend Platten, keine Vorhersage für genau diese.`,
    advice: vergleich.level === 'replace' ? 'Backup prüfen und Ersatz einplanen.' : 'Backup prüfen und den Verlauf beobachten.',
  };
}
