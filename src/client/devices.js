// Einträge einer Auswahlliste für ein Gerät (Mikrofon, Kamera, Lautsprecher). Diese
// Datei weiß nichts von der Anzeige, sie lässt sich im Node testen.

// devices: das Ergebnis von enumerateDevices(), activeId: Kennung des Geräts, das
// gerade in Gebrauch ist. Liefert die Einträge und den Wert, der als gewählt gilt.
export function deviceOptions(devices, activeId) {
    const list = Array.isArray(devices) ? devices : [];
    if (!list.length) {
        // Findet der Browser kein Gerät (je nach Handy üblich bei Lautsprechern),
        // steht sonst eine leere Liste da
        return { options: [{ value: '', label: 'Automatisch' }], selected: '' };
    }
    const options = list.map((device, index) => ({
        value: device.deviceId,
        // Namen zeigen die Browser erst, nachdem der Zugriff erlaubt wurde
        label: device.label || `Gerät ${index + 1}`,
    }));
    // Fehlt das aktive Gerät in der Liste (etwa weil es zwischenzeitlich verschwand),
    // steht der erste Eintrag als gewählt da; in Gebrauch bleibt aber das aktive Gerät
    const selected = options.some((option) => option.value === activeId) ? activeId : options[0].value;
    return { options, selected };
}
