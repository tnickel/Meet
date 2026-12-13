import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HELP, SHORTCUTS, isTyping, keyLabel, matchShortcut } from '../src/client/shortcuts.js';

// Ein Ziel außerhalb von Feldern: closest() findet dort kein Feld
const outside = { closest: () => null };
// Ein Ziel in einem Feld, etwa der Buchstabe eines Texts: closest() liefert das Feld
const inField = { closest: () => ({ tagName: 'INPUT' }) };

// Ein Tastendruck mit Strg außerhalb eines Feldes. Über additions schalten Zusatztasten zu
const press = (code, additions = {}, target = outside) => ({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, code, target, ...additions });

describe('Tastaturkürzel erkennen', () => {
    it('ordnet jeder Lage die Kennung ihres Kürzels zu', () => {
        assert.equal(matchShortcut(press('KeyD')), 'mic');
        assert.equal(matchShortcut(press('KeyE')), 'camera');
        assert.equal(matchShortcut(press('KeyB', { shiftKey: true })), 'screen');
        assert.equal(matchShortcut(press('KeyC', { shiftKey: true })), 'chat');
        assert.equal(matchShortcut(press('KeyF', { shiftKey: true })), 'fullscreen');
        assert.equal(matchShortcut(press('KeyV', { shiftKey: true })), 'leave');
    });

    it('gilt auch mit der Befehlstaste des Mac', () => {
        assert.equal(matchShortcut(press('KeyD', { ctrlKey: false, metaKey: true })), 'mic');
        assert.equal(matchShortcut(press('KeyV', { ctrlKey: false, metaKey: true, shiftKey: true })), 'leave');
    });

    it('verlangt die Zusatztaste genau wie festgelegt', () => {
        // Ohne Strg ist D nur ein Buchstabe
        assert.equal(matchShortcut(press('KeyD', { ctrlKey: false })), null);
        // Mit Umschalt ist es nicht das Mikrofon
        assert.equal(matchShortcut(press('KeyD', { shiftKey: true })), null);
        // Ohne Umschalt ist B nicht das Teilen
        assert.equal(matchShortcut(press('KeyB')), null);
        assert.equal(matchShortcut(press('KeyE', { shiftKey: true })), null);
    });

    it('schließt Alt aus: AltGr meldet sich unter Windows als Strg + Alt', () => {
        assert.equal(matchShortcut(press('KeyD', { altKey: true })), null);
        assert.equal(matchShortcut(press('KeyV', { altKey: true, shiftKey: true })), null);
    });

    it('kennt ? als Übersicht, aber nur mit Umschalt und ohne Strg', () => {
        assert.equal(matchShortcut(press('Slash', { ctrlKey: false, shiftKey: true })), HELP.id);
        assert.equal(matchShortcut(press('Slash')), null);
        assert.equal(matchShortcut(press('Slash', { shiftKey: true })), null);
        assert.equal(matchShortcut(press('Slash', { ctrlKey: false })), null);
    });

    it('kennt andere Tasten und wiederholtes Drücken nicht', () => {
        assert.equal(matchShortcut(press('KeyA')), null);
        assert.equal(matchShortcut(press('Enter')), null);
        assert.equal(matchShortcut(press('Escape')), null);
        assert.equal(matchShortcut(press(undefined)), null);
    });

    it('ist eindeutig: keine Lage kommt zweimal vor', () => {
        const places = [...SHORTCUTS, HELP].map((shortcut) => `${shortcut.code}:${shortcut.shift}:${Boolean(shortcut.plain)}`);
        assert.equal(new Set(places).size, places.length);
    });
});

describe('Tastendruck in einem Feld', () => {
    const inside = (target) => ({ ctrlKey: true, shiftKey: true, code: 'KeyV', target });

    it('lässt Kürzel in einem Feld links liegen, auch wenn das Ziel selbst keines ist', () => {
        assert.equal(isTyping(inField), true);
        assert.equal(matchShortcut(inside(inField)), null);
    });

    it('nimmt Tastendrücke außerhalb von Feldern und ohne Ziel', () => {
        assert.equal(isTyping(outside), false);
        assert.equal(matchShortcut(inside(outside)), 'leave');
        assert.equal(isTyping(null), false);
        assert.equal(isTyping({}), false);
        assert.equal(matchShortcut(inside(undefined)), 'leave');
    });
});

describe('Aufschrift der Kürzel', () => {
    const find = (id) => [...SHORTCUTS, HELP].find((shortcut) => shortcut.id === id);

    it('nennt Strg, Umschalt und die Taste', () => {
        assert.equal(keyLabel(find('mic')), 'Strg + D');
        assert.equal(keyLabel(find('camera')), 'Strg + E');
        assert.equal(keyLabel(find('screen')), 'Strg + Umschalt + B');
        assert.equal(keyLabel(find('leave')), 'Strg + Umschalt + V');
        assert.equal(keyLabel(find('help')), '?');
    });

    it('nennt am Mac die Zeichen der Tasten', () => {
        assert.equal(keyLabel(find('mic'), { mac: true }), '⌘D');
        assert.equal(keyLabel(find('chat'), { mac: true }), '⇧⌘C');
        assert.equal(keyLabel(find('help'), { mac: true }), '?');
    });

    it('hat für jedes Kürzel eine Erklärung und eine Aufschrift', () => {
        for (const shortcut of [...SHORTCUTS, HELP]) {
            assert.match(shortcut.label, /\S/);
            assert.ok(keyLabel(shortcut));
        }
    });
});
