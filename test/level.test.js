import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CEILING_DB, FLOOR_DB, PICK_UP_DB, createLevelMeter, decibels, meterShare } from '../src/client/level.js';

// Samples eines Tons mit der gegebenen Stärke (Ausschlag 0 bis 1), wie sie ein
// Analyse-Knoten liefert
const tone = (amplitude, count = 1024) => Array.from({ length: count }, (_, index) => amplitude * Math.sin((2 * Math.PI * index) / 32));
const silence = (count = 1024) => new Array(count).fill(0);

describe('Stärke eines Tons', () => {
    it('rechnet aus den Samples Dezibel: volle Stärke 0 dB, die Hälfte −6 dB', () => {
        // Ein Sinus mit Ausschlag 1 hat den Effektivwert 0,707, das sind −3 dB
        assert.ok(Math.abs(decibels(tone(1)) + 3.01) < 0.01);
        assert.ok(Math.abs(decibels(tone(0.5)) + 9.03) < 0.01);
        // Eine gleichbleibende Spannung in voller Stärke: 0 dB
        assert.equal(decibels(new Array(64).fill(1)), 0);
    });

    it('setzt Stille und sehr leise Töne unten an', () => {
        assert.equal(decibels(silence()), -100);
        assert.equal(decibels(silence(1)), -100);
        assert.equal(decibels([]), -100);
        // Leiser als −100 dB gilt ebenfalls als Stille
        assert.equal(decibels(tone(1e-8)), -100);
    });

    it('reiht Sprechen über und Zimmerluftrauschen unter der Schwelle ein', () => {
        // Die Töne des Browser-Tests (Ausschlag 0,25) und übliche Sprachlautstärke
        for (const amplitude of [0.05, 0.1, 0.25, 0.5]) assert.ok(decibels(tone(amplitude)) > PICK_UP_DB, `Ausschlag ${amplitude}`);
        assert.ok(decibels(tone(0.003)) < PICK_UP_DB);
    });
});

describe('Skala der Anzeige', () => {
    it('bildet den Bereich von unten bis oben auf 0 bis 1 ab und hält dort an', () => {
        assert.equal(meterShare(FLOOR_DB), 0);
        assert.equal(meterShare(CEILING_DB), 1);
        assert.equal(meterShare(FLOOR_DB - 20), 0);
        assert.equal(meterShare(CEILING_DB + 20), 1);
        // 0 dB ist bereits lauter als das obere Ende
        assert.equal(meterShare(0), 1);
        assert.equal(meterShare(-33), 0.5);
    });

    it('teilt sich in einen unteren Teil, der noch kein Aufnehmen ist', () => {
        // Die Schwelle liegt im unteren Drittel: Rauschen bleibt darunter, Sprechen ragt deutlich darüber
        const threshold = meterShare(PICK_UP_DB);
        assert.ok(threshold > 0.2 && threshold < 0.45);
        assert.ok(meterShare(decibels(tone(0.25))) > 0.7);
        assert.ok(meterShare(decibels(tone(0.003))) < threshold);
    });
});

describe('Zusammenfassung der Messungen', () => {
    const at = (seconds) => seconds * 1000;
    const meterAt = (now) => createLevelMeter({ now });

    it('zeigt sofort die neue Stärke an', () => {
        const meter = createLevelMeter({ now: () => 0 });
        assert.deepEqual(meter.push(-20), { peak: -20, loud: true });
        assert.deepEqual(meter.push(-15), { peak: -15, loud: true });
    });

    it('hält eine Spitze kurz fest und lässt sie dann auf den aktuellen Wert fallen', () => {
        let time = 0;
        const meter = meterAt(() => time);
        meter.push(-10);
        time = at(0.3);
        assert.equal(meter.push(-55).peak, -10, 'nach 0,3 s noch die Spitze');
        time = at(0.7);
        assert.equal(meter.push(-55).peak, -55, 'nach 0,7 s der aktuelle Wert');
        time = at(1);
        assert.equal(meter.push(-30).peak, -30, 'ein neuer Ton ist sofort zu sehen');
    });

    it('hält das Urteil „nimmt auf" über Pausen zwischen Wörtern', () => {
        let time = 0;
        const meter = meterAt(() => time);
        assert.equal(meter.push(-55).loud, false, 'Rauschen nimmt nicht auf');
        assert.equal(meter.push(-20).loud, true);
        time = at(0.8);
        assert.equal(meter.push(-55).loud, true, 'eine Pause von 0,8 s übersteht das Urteil');
        time = at(1.4);
        assert.equal(meter.push(-55).loud, false, 'nach 1,4 s Stille gilt das Mikrofon als still');
    });

    it('beginnt nach dem Zurücksetzen wieder mit Stille', () => {
        const meter = createLevelMeter({ now: () => 0 });
        meter.push(-5);
        meter.reset();
        assert.deepEqual(meter.push(-70), { peak: -70, loud: false });
    });
});
