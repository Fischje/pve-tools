import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalize } from '../src/smart.js';
import { rate } from '../src/rating.js';
import { vergleicheMitBackblaze, bereichFuer, wertFuer, prozentInEinemJahr, halbwertMonate } from '../src/backblaze.js';
import * as fx from '../src/demo/fixtures.js';

const vergleich = (json) => vergleicheMitBackblaze(normalize(json));
const wert = (v, id) => v.werte.find((w) => w.id === id);

test('Datendatei: Quelle, Lizenz und Bereiche vorhanden, aufsteigend', () => {
  const d = JSON.parse(fs.readFileSync(new URL('../src/backblaze-daten.json', import.meta.url), 'utf8'));
  assert.match(d.lizenz, /MIT/);
  assert.match(d.quelle, /Backblaze/);
  for (const id of ['5', '187', '188', '197', '198', '199']) {
    const b = d.attribute[id].bereiche;
    assert.ok(b.length >= 2, `Attribut ${id}`);
    for (const x of b) assert.ok(x.von <= x.bis && x.afr >= 0 && x.spanne[0] <= x.afr && x.afr <= x.spanne[1], `Attribut ${id} ${x.von}-${x.bis}`);
  }
});

test('gesunde Exos: alle Zähler auf 0, kein Befund, Vergleichswert rund 2,5 %', () => {
  const v = vergleich(fx.exos12());
  assert.equal(v.level, 'ok');
  assert.equal(wert(v, 5).wert, 0);
  assert.equal(v.normalImJahr, 2.5);
  const r = rate(normalize(fx.exos12()));
  assert.equal(r.level, 'ok');
  assert.ok(!r.findings.some((f) => f.code === 'backblaze'));
  assert.ok(r.backblaze);
});

test('wenige umgelagerte Sektoren: Statistik unauffällig, eigene Regel bleibt Beobachten', () => {
  const r = rate(normalize(fx.exos12({ reallocated: 3 })), { baseline: { reallocated: 3 } });
  assert.equal(r.backblaze.level, 'ok');
  assert.equal(r.level, 'watch');
});

test('20 umgelagerte Sektoren: über 20 % Ausfallrate => Bald tauschen, auch wenn der Wert stabil ist', () => {
  const r = rate(normalize(fx.exos12({ reallocated: 20 })), { baseline: { reallocated: 20 } });
  assert.equal(r.backblaze.level, 'replace');
  assert.equal(r.level, 'replace');
  const f = r.findings.find((x) => x.code === 'backblaze');
  assert.match(f.title, /Backblaze/);
  assert.match(f.text, /Umgelagerte Sektoren 20/);
  assert.match(f.text, /keine Vorhersage/);
  assert.ok(wert(r.backblaze, 5).faktor > 5);
});

test('ein wartender Sektor: Statistik sagt Bald tauschen, die eigene Regel Kritisch bleibt', () => {
  const r = rate(normalize(fx.exos12({ pending: 1 })));
  assert.equal(r.backblaze.level, 'replace');
  assert.equal(r.level, 'critical');
});

test('CRC-Fehler werden nur angezeigt, nicht bewertet', () => {
  const v = vergleich(fx.exos12({ crc: 50 }));
  assert.equal(wert(v, 199).wirkung, 'anzeige');
  assert.ok(wert(v, 199).afr > 0.1);
  assert.equal(v.level, 'ok');
  assert.notEqual(v.hoechster.id, 199);
});

test('Seagate-Fall: Lesefehler bestimmen das höchste Risiko', () => {
  const v = vergleich(fx.seagateDefekt());
  assert.equal(v.hoechster.id, 187);
  assert.equal(v.level, 'replace');
});

test('nur HDDs: SSD und NVMe werden nicht verglichen', () => {
  assert.equal(vergleich(fx.wdSsd86()), null);
  assert.equal(vergleich(fx.nvme()), null);
  assert.equal(rate(normalize(fx.nvme())).backblaze, null);
});

test('Bereiche: Grenzen, Werte über dem höchsten Bereich, Lücken', () => {
  const b = [{ von: 0, bis: 0, afr: 0.02, spanne: [0.01, 0.03] }, { von: 1, bis: 4, afr: 0.03, spanne: [0.01, 0.06] }, { von: 4, bis: 16, afr: 0.07, spanne: [0.04, 0.1] }];
  assert.equal(bereichFuer(b, 0).afr, 0.02);
  assert.equal(bereichFuer(b, 4).afr, 0.03);
  assert.equal(bereichFuer(b, 5).afr, 0.07);
  const ueber = bereichFuer(b, 500);
  assert.equal(ueber.afr, 0.07);
  assert.equal(ueber.darueber, true);
  assert.equal(bereichFuer([{ von: 1, bis: 2, afr: 0.1, spanne: [0, 0.2] }], 0), null);
});

test('Befehls-Zeitüberschreitungen (188): gepacktes Seagate-Feld wird zerlegt', () => {
  assert.equal(wertFuer(188, { raw: 4295032833, rawString: '1 1 1' }), 1);
  assert.equal(wertFuer(188, { raw: 7, rawString: '7' }), 7);
  assert.equal(wertFuer(188, { raw: 99, rawString: '5 3 1' }), 99); // nicht aufsteigend: Rohwert
  assert.equal(wertFuer(5, { raw: 12, rawString: '1 2 3' }), 12);
});

test('Umrechnung jährliche Rate => Wahrscheinlichkeit und Halbwertszeit', () => {
  assert.equal(prozentInEinemJahr(0), 0);
  assert.equal(prozentInEinemJahr(0.1), 9.5);
  assert.equal(prozentInEinemJahr(1.5), 77.7);
  assert.equal(halbwertMonate(0.6931), 12);
  assert.equal(halbwertMonate(0), null);
});
