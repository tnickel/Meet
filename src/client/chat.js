// Der Text-Chat: Nachrichten gehen als kleine Datenpakete an alle im Meeting. Diese
// Datei weiß nichts von der Anzeige, sie lässt sich im Node testen.

export const CHAT_TOPIC = 'chat';
export const CHAT_MAX_LENGTH = 500;

// Bereinigt den Text einer neuen Nachricht. Leer, wenn nichts übrig bleibt.
// Nach Zeichen statt nach UTF-16-Einheiten kürzen, damit kein Emoji zerfällt.
export function cleanChatText(raw) {
    if (typeof raw !== 'string') return '';
    return [...raw.trim()].slice(0, CHAT_MAX_LENGTH).join('').trim();
}

// Das Paket einer Nachricht: {"t":"chat","text":"…"} in UTF-8
export function encodeChatMessage(text) {
    return new TextEncoder().encode(JSON.stringify({ t: CHAT_TOPIC, text }));
}

// Liest ein empfangenes Paket. Liefert null für alles, was keine Chatnachricht ist:
// kaputtes JSON, ein anderes Thema, kein Text.
export function decodeChatMessage(payload) {
    let message;
    try {
        message = JSON.parse(new TextDecoder().decode(payload));
    } catch {
        return null;
    }
    const text = cleanChatText(message?.t === CHAT_TOPIC ? message.text : null);
    return text ? { text } : null;
}

// Zählt Nachrichten, die eingetroffen sind, während der Chat geschlossen war
export function createUnread() {
    let count = 0;
    return {
        get count() {
            return count;
        },
        add() {
            count += 1;
        },
        reset() {
            count = 0;
        },
    };
}
