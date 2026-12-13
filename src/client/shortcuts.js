// Tastaturkürzel des Meeting-Raums. Diese Datei weiß nichts von der Anzeige, sie lässt
// sich im Node testen.
//
// Jedes Kürzel hat eine Kennung (id): app.js führt aus, was dazu gehört. code ist die
// Taste nach ihrer Lage auf der Tastatur (etwa KeyD), nicht nach ihrem Zeichen: So gilt
// das Kürzel auch auf Tastaturen mit anderen Schriftzeichen. Die Kürzel verlangen Strg
// (am Mac ⌘), damit beim Schreiben im Chat nichts ausgelöst wird.

export const SHORTCUTS = [
    { id: 'mic', code: 'KeyD', shift: false, label: 'Mikrofon ein- und ausschalten' },
    { id: 'camera', code: 'KeyE', shift: false, label: 'Kamera ein- und ausschalten' },
    { id: 'screen', code: 'KeyB', shift: true, label: 'Bildschirm teilen und beenden' },
    { id: 'chat', code: 'KeyC', shift: true, label: 'Chat öffnen und schließen' },
    { id: 'fullscreen', code: 'KeyF', shift: true, label: 'Geteilten Bildschirm im Vollbild anzeigen' },
    { id: 'leave', code: 'KeyV', shift: true, label: 'Meeting verlassen' },
];

// Die Übersicht aller Kürzel öffnet und schließt ? (Umschalt und /), ganz ohne Strg
export const HELP = { id: 'help', code: 'Slash', shift: true, plain: true, label: 'Diese Übersicht öffnen und schließen' };

const KEY_NAMES = { KeyD: 'D', KeyE: 'E', KeyB: 'B', KeyC: 'C', KeyF: 'F', KeyV: 'V', Slash: '/' };

// Die Tasten eines Kürzels als lesbarer Text. mac: ⌘ statt Strg, wie am Mac üblich
export function keyLabel({ code, shift, plain }, { mac = false } = {}) {
    const key = KEY_NAMES[code];
    if (plain) return key === '/' && shift ? '?' : key;
    return mac ? `${shift ? '⇧' : ''}⌘${key}` : `Strg${shift ? ' + Umschalt' : ''} + ${key}`;
}

// Geht der Tastendruck an ein Eingabefeld (etwa den Chat oder eine Auswahlliste), gehört
// er dem Text
export function isTyping(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
}

// Welches Kürzel wurde gedrückt? Liefert seine Kennung oder null. Eingabe sind die
// Zusatztasten, die Lage der Taste und das Element, das den Tastendruck bekam.
export function matchShortcut({ ctrlKey, shiftKey, altKey, metaKey, code, target }) {
    if (isTyping(target)) return null;
    const command = ctrlKey || metaKey;
    for (const shortcut of [HELP, ...SHORTCUTS]) {
        if (shortcut.plain) {
            // ? : Umschalt und /, ohne Strg
            if (!command && !altKey && shiftKey && code === shortcut.code) return shortcut.id;
        } else if (command && !altKey && shiftKey === shortcut.shift && code === shortcut.code) {
            // Mit Alt zusammen ist ausgeschlossen: AltGr (etwa für @ und \) meldet sich
            // unter Windows als Strg + Alt
            return shortcut.id;
        }
    }
    return null;
}
