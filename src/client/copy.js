import { icon } from './ui.js';

// Kopiert Text in die Zwischenablage und bestätigt es zwei Sekunden lang an der
// Schaltfläche, die es angefordert hat: Ihr Kopier-Symbol wird zum Häkchen, „kopieren"
// wird in Aufschrift und Hinweis zu „kopiert". Klappt das Kopieren nicht (etwa ohne
// HTTPS oder ohne Erlaubnis des Browsers), ruft es fail auf.
export function createCopier() {
    // Die laufende Bestätigung je Schaltfläche, damit ein zweiter Klick sie nicht überdauert
    const confirmations = new WeakMap();
    return async (button, text, fail) => {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            return fail();
        }
        // Steht die Bestätigung eines früheren Klicks noch da, wird sie zuerst zurückgedreht:
        // Sonst gälte „kopiert" als die eigentliche Aufschrift und bliebe stehen
        confirmations.get(button)?.();

        // Im Seitenbaum statt als Zeichenfolge: Der Browser speichert ein Symbol anders ab,
        // als es geschrieben stand, ein Ersetzen am Text hätte nichts getroffen (am 13.12.2026
        // im Browser-Test gemessen: Das Häkchen erschien nie). Was verändert wird, wird
        // merklich gemacht, um es zurückzudrehen, ohne andere Inhalte der Schaltfläche
        // anzufassen (etwa die Meeting-Zahl in der Kopfzeile)
        const icons = [...button.querySelectorAll('svg')].map((original) => {
            const check = document.createRange().createContextualFragment(icon('check')).firstElementChild;
            original.replaceWith(check);
            return { original, check };
        });
        const texts = [];
        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const original = node.nodeValue;
            if (!original.includes('kopieren')) continue;
            node.nodeValue = original.replaceAll('kopieren', 'kopiert');
            texts.push({ node, original, changed: node.nodeValue });
        }
        const title = button.title;
        // Auch „Einladungslink kopieren" wird zu „Einladungslink kopiert"
        button.title = title.replaceAll('kopieren', 'kopiert');

        const undo = () => {
            clearTimeout(timer);
            confirmations.delete(button);
            for (const { original, check } of icons) if (check.isConnected) check.replaceWith(original);
            // Was inzwischen anders heißt, bleibt so
            for (const { node, original, changed } of texts) if (node.isConnected && node.nodeValue === changed) node.nodeValue = original;
            button.title = title;
        };
        const timer = setTimeout(undo, 2000);
        confirmations.set(button, undo);
    };
}
