import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TILE_RATIO, fitStrip, fitTiles } from '../src/client/tiles.js';

// Maße der Fläche ohne Abstand nach außen, so wie app.js sie misst (Bühne ohne ihr
// Polster von 1rem je Seite). Der Abstand zwischen den Kacheln ist 0.75rem.
const GAP = 12;
const laptop = { width: 1248, height: 660, gap: GAP };

describe('fitTiles', () => {
    it('macht eine einzelne Kachel so groß wie die Fläche es hergibt', () => {
        // Breite begrenzt
        assert.deepEqual(fitTiles({ count: 1, ...laptop }), { columns: 1, rows: 1, tileWidth: 1173, tileHeight: 659.81 });
        // Höhe begrenzt
        assert.deepEqual(fitTiles({ count: 1, width: 1888, height: 920, gap: GAP }), { columns: 1, rows: 1, tileWidth: 1635, tileHeight: 919.69 });
    });

    it('stellt auf dem Laptop vier Personen als 2 × 2 dar und fünf als 3 + 2', () => {
        assert.deepEqual(fitTiles({ count: 2, ...laptop }), { columns: 2, rows: 1, tileWidth: 618, tileHeight: 347.63 });
        assert.deepEqual(fitTiles({ count: 3, ...laptop }), { columns: 2, rows: 2, tileWidth: 576, tileHeight: 324 });
        assert.deepEqual(fitTiles({ count: 4, ...laptop }), { columns: 2, rows: 2, tileWidth: 576, tileHeight: 324 });
        assert.deepEqual(fitTiles({ count: 5, ...laptop }), { columns: 3, rows: 2, tileWidth: 408, tileHeight: 229.5 });
    });

    it('findet auch im halben Laptop-Fenster eine Anordnung, die vollständig passt', () => {
        // Fenster 683 × 650. Vorher standen drei Reihen in der Breite gerechnet und
        // ragten über die Bühne; jetzt begrenzt die Höhe die Kacheln
        const fit = fitTiles({ count: 5, width: 651, height: 492, gap: GAP });
        assert.deepEqual(fit, { columns: 2, rows: 3, tileWidth: 277, tileHeight: 155.81 });
        assert.ok(fit.columns * fit.tileWidth + GAP * (fit.columns - 1) <= 651);
        assert.ok(fit.rows * fit.tileHeight + GAP * (fit.rows - 1) <= 492 + 0.05);
    });

    it('stapelt auf dem Handy hochkant untereinander in voller Breite statt klein nebeneinander', () => {
        // Handy 390 × 844
        assert.deepEqual(fitTiles({ count: 2, width: 358, height: 686, gap: GAP }), { columns: 1, rows: 2, tileWidth: 358, tileHeight: 201.38 });
        assert.equal(fitTiles({ count: 3, width: 358, height: 686, gap: GAP }).columns, 1);
        assert.equal(fitTiles({ count: 4, width: 358, height: 686, gap: GAP }).columns, 1);
        assert.equal(fitTiles({ count: 5, width: 358, height: 686, gap: GAP }).columns, 1);
    });

    it('nimmt zwei Spalten, wenn sie fast dieselbe Größe bringen und die Breite besser füllen', () => {
        const area = { count: 5, width: 328, height: 500, gap: GAP };
        // Eine Spalte: 161 px breite Kacheln in 5 Reihen. Zwei Spalten: 158 px, dafür in der vollen Breite
        assert.equal(fitTiles({ ...area, fillShare: 1 }).columns, 1);
        assert.equal(fitTiles({ ...area, fillShare: 1 }).tileWidth, 160);
        const fit = fitTiles(area);
        assert.deepEqual(fit, { columns: 2, rows: 3, tileWidth: 158, tileHeight: 88.88 });
    });

    it('nimmt mehr Spalten nur, wenn die Kachel höchstens wenig kleiner wird', () => {
        // Großer Bildschirm: fünf in einer Reihe wären deutlich kleiner als 3 + 2
        const fit = fitTiles({ count: 5, width: 1888, height: 920, gap: GAP });
        assert.equal(fit.columns, 3);
        assert.equal(fit.tileWidth, 621);
    });

    it('teilt auf dem Handy quer in zwei Reihen auf, statt fünf winzige nebeneinander zu setzen', () => {
        // Handy quer 667 × 375: Fläche 635 × 217
        assert.deepEqual(fitTiles({ count: 5, width: 635, height: 217, gap: GAP }), { columns: 3, rows: 2, tileWidth: 182, tileHeight: 102.38 });
    });

    it('rechnet ohne Personen oder ohne Fläche nichts aus', () => {
        const nothing = { columns: 1, rows: 0, tileWidth: 0, tileHeight: 0 };
        assert.deepEqual(fitTiles({ count: 0, width: 500, height: 500 }), nothing);
        assert.deepEqual(fitTiles({ count: 3, width: 0, height: 500 }), nothing);
        assert.deepEqual(fitTiles({ count: 3, width: 500, height: -1 }), nothing);
        assert.deepEqual(fitTiles({ count: -2, width: 500, height: 500 }), nothing);
    });

    it('nimmt ganzzahlige Personenzahlen', () => {
        assert.equal(fitTiles({ count: 2.7, ...laptop }).rows, 1);
    });

    it('lässt die Wand in keinem Fenster über die Fläche ragen und hält 16:9', () => {
        for (const [width, height] of [
            [328, 464], [358, 686], [576, 122], [635, 217], [651, 492], [768, 410], [992, 410], [1248, 660], [1888, 920], [2528, 920], [200, 900], [1500, 120],
        ]) {
            for (let count = 1; count <= 20; count += 1) {
                const fit = fitTiles({ count, width, height, gap: GAP });
                const needed = { width: fit.columns * fit.tileWidth + GAP * (fit.columns - 1), height: fit.rows * fit.tileHeight + GAP * (fit.rows - 1) };
                assert.ok(needed.width <= width + 0.01, `${count} Personen in ${width}×${height}: ${needed.width} zu breit`);
                assert.ok(needed.height <= height + 0.05, `${count} Personen in ${width}×${height}: ${needed.height} zu hoch`);
                assert.ok(Math.abs(fit.tileWidth / fit.tileHeight - TILE_RATIO) < 0.01, '16:9');
                assert.ok(fit.columns * fit.rows >= count, 'alle haben Platz');
                assert.ok(fit.tileWidth > 0);
            }
        }
    });
});

describe('fitStrip', () => {
    // Der Streifen rechts vom geteilten Bild: höchstens 268 px breit (zwei Bilder in voller
    // Größe samt Abstand), die Bilder höchstens 128 px
    const strip = { maxWidth: 268, maxHeight: 244, gap: GAP, cap: 128 };

    it('stellt fünf Kamerabilder in zwei Spalten auf, wenn eine Spalte zu hoch würde', () => {
        // Fenster 640 × 280. Untereinander bräuchten fünf Bilder 348 px, der Streifen hat 244 px
        assert.deepEqual(fitStrip({ count: 5, ...strip }), { columns: 2, rows: 3, tileWidth: 128, tileHeight: 72 });
    });

    it('lässt bis drei Kamerabilder untereinander stehen und dem geteilten Bild die Breite', () => {
        assert.deepEqual(fitStrip({ count: 1, ...strip }), { columns: 1, rows: 1, tileWidth: 128, tileHeight: 72 });
        assert.deepEqual(fitStrip({ count: 3, ...strip }), { columns: 1, rows: 3, tileWidth: 128, tileHeight: 72 });
    });

    it('teilt in sehr flachen Fenstern auf mehr Spalten auf und macht die Bilder kleiner', () => {
        // Höhe 120 px: drei Spalten mit zwei Reihen lassen den Bildern 81 px, zwei Spalten nur 56 px
        assert.deepEqual(fitStrip({ count: 5, ...strip, maxHeight: 120 }), { columns: 3, rows: 2, tileWidth: 81, tileHeight: 45.56 });
    });

    it('rechnet ohne Personen oder ohne Fläche nichts aus', () => {
        const nothing = { columns: 1, rows: 0, tileWidth: 0, tileHeight: 0 };
        assert.deepEqual(fitStrip({ count: 0, ...strip }), nothing);
        assert.deepEqual(fitStrip({ count: 2, ...strip, maxWidth: 0 }), nothing);
        assert.deepEqual(fitStrip({ count: 2, ...strip, maxHeight: -5 }), nothing);
    });

    it('passt in keinen Fenster in die Breite oder Höhe des Streifens und bleibt unter der Höchstbreite', () => {
        for (const [maxWidth, maxHeight] of [[268, 244], [268, 336], [268, 120], [268, 80], [268, 40], [200, 300], [268, 60]]) {
            for (let count = 1; count <= 20; count += 1) {
                const fit = fitStrip({ count, maxWidth, maxHeight, gap: GAP, cap: 128 });
                const needed = { width: fit.columns * fit.tileWidth + GAP * (fit.columns - 1), height: fit.rows * fit.tileHeight + GAP * (fit.rows - 1) };
                assert.ok(needed.width <= maxWidth + 0.01, `${count} Bilder in ${maxWidth}×${maxHeight}: ${needed.width} zu breit`);
                assert.ok(needed.height <= maxHeight + 0.05, `${count} Bilder in ${maxWidth}×${maxHeight}: ${needed.height} zu hoch`);
                assert.ok(fit.tileWidth <= 128, 'höchstens 128 px breit');
                assert.ok(fit.columns * fit.rows >= count, 'alle haben Platz');
                assert.ok(fit.tileWidth > 0);
            }
        }
    });
});
