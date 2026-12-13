// Wie breit werden die Kacheln der Wand (die Kamerabilder ohne geteilten Bildschirm),
// und wie stehen die kleinen Kamerabilder neben einem geteilten Bild (fitStrip)?
// Diese Datei weiß nichts von der Anzeige, sie lässt sich im Node testen.
//
// Gesucht ist die Zahl der Spalten, mit der die Kacheln (Seitenverhältnis 16:9) am
// größten werden. Kommt eine Anordnung mit mehr Spalten fast auf dieselbe Größe, ist
// sie vorzuziehen: Sie füllt die Fläche besser, etwa auf dem Handy hochkant.

export const TILE_RATIO = 16 / 9;

// width und height: Fläche der Wand in Pixeln ohne Abstand nach außen, gap: Abstand
// zwischen den Kacheln. Liefert Spalten, Reihen und die Maße einer Kachel.
export function fitTiles({ count, width, height, gap = 12, ratio = TILE_RATIO, fillShare = 0.9 }) {
    const total = Math.max(0, Math.floor(count));
    if (!total || !(width > 0) || !(height > 0)) return { columns: 1, rows: 0, tileWidth: 0, tileHeight: 0 };

    // Kachelbreite bei einer gegebenen Zahl von Spalten: Sie muss in Breite und Höhe
    // der Fläche passen
    const sizeFor = (columns) => {
        const rows = Math.ceil(total / columns);
        const cellWidth = (width - gap * (columns - 1)) / columns;
        const cellHeight = (height - gap * (rows - 1)) / rows;
        return Math.max(0, Math.min(cellWidth, cellHeight * ratio));
    };

    // Die größte Kachel; bei gleicher Größe die mit weniger Spalten
    let best = { columns: 1, size: 0 };
    for (let columns = 1; columns <= total; columns += 1) {
        const size = sizeFor(columns);
        if (size > best.size + 0.5) best = { columns, size };
    }

    // Mehr Spalten, sofern die Kachel dabei höchstens wenig kleiner wird
    let columns = best.columns;
    for (let more = best.columns + 1; more <= total; more += 1) {
        if (sizeFor(more) >= best.size * fillShare) columns = more;
    }

    const tileWidth = Math.floor(sizeFor(columns));
    return { columns, rows: Math.ceil(total / columns), tileWidth, tileHeight: Math.round((tileWidth / ratio) * 100) / 100 };
}

// ─── Die kleinen Kamerabilder neben dem geteilten Bild (Handy quer) ─────────
//
// Sie stehen rechts in einem Streifen von höchstens maxWidth Breite und maxHeight Höhe.
// Gesucht ist die Zahl der Spalten, mit der sie am größten werden, höchstens cap breit.
// Bringen mehrere Spalten fast dieselbe Größe, ist die mit den wenigsten vorzuziehen:
// Sie lässt dem geteilten Bild links mehr Breite.
export function fitStrip({ count, maxWidth, maxHeight, gap = 12, ratio = TILE_RATIO, cap = 128 }) {
    const total = Math.max(0, Math.floor(count));
    if (!total || !(maxWidth > 0) || !(maxHeight > 0)) return { columns: 1, rows: 0, tileWidth: 0, tileHeight: 0 };

    const sizes = Array.from({ length: total }, (_, index) => {
        const columns = index + 1;
        const rows = Math.ceil(total / columns);
        const cellWidth = Math.min(cap, (maxWidth - gap * (columns - 1)) / columns);
        const cellHeight = (maxHeight - gap * (rows - 1)) / rows;
        return Math.max(0, Math.min(cellWidth, cellHeight * ratio));
    });

    const largest = Math.max(...sizes);
    const columns = sizes.findIndex((size) => size >= largest * 0.9) + 1;
    const tileWidth = Math.floor(sizes[columns - 1]);
    return { columns, rows: Math.ceil(total / columns), tileWidth, tileHeight: Math.round((tileWidth / ratio) * 100) / 100 };
}
