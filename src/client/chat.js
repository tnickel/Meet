// Der Text-Chat: Nachrichten gehen als kleine Datenpakete an alle im Meeting. Diese
// Datei weiß nichts von der Anzeige, sie lässt sich im Node testen.

export const CHAT_TOPIC = 'chat';
export const CHAT_MAX_LENGTH = 500;
// Der Verlauf: Der Server hebt ihn auf, solange das Meeting besteht
// (/api/meetings/<Zahl>/chat). Ist er dort nicht zu bekommen, hilft der Weg über die
// anderen: Wer dazukommt, fragt danach, und sie schicken, was sie haben
export const CHAT_HISTORY_TOPIC = 'chat-verlauf';
// So viele Nachrichten gehen höchstens an jemanden, der dazukommt (die neuesten)
export const CHAT_HISTORY_MAX = 500;
// Ein Datenpaket trägt sicher etwa 15 KB. Ein langer Verlauf geht deshalb in mehreren
const HISTORY_PACKET_BYTES = 12_000;
const NAME_MAX_LENGTH = 40;

// Bereinigt den Text einer neuen Nachricht. Leer, wenn nichts übrig bleibt.
// Nach Zeichen statt nach UTF-16-Einheiten kürzen, damit kein Emoji zerfällt.
export function cleanChatText(raw) {
    if (typeof raw !== 'string') return '';
    return [...raw.trim()].slice(0, CHAT_MAX_LENGTH).join('').trim();
}

const encode = (message) => new TextEncoder().encode(JSON.stringify(message));

// Die Kennung einer Nachricht. An ihr erkennen alle dieselbe Nachricht wieder, auch wenn
// mehrere den Verlauf schicken. Alles andere als eine Kennung gilt als keine
const cleanId = (raw) => (typeof raw === 'string' && /^[\w-]{1,80}$/.test(raw) ? raw : null);

const cleanName = (raw) => (typeof raw === 'string' ? [...raw.trim()].slice(0, NAME_MAX_LENGTH).join('') : '');

// Das Paket einer Nachricht: {"t":"chat","id":"…","text":"…"} in UTF-8
export function encodeChatMessage(text, id) {
    return encode({ t: CHAT_TOPIC, id, text });
}

// Liest ein empfangenes Paket. Liefert null für alles, was keine Chatnachricht ist:
// kaputtes JSON, ein anderes Thema, kein Text. Einen Namen trägt nur, was der Server aus dem
// Vorabchat weitergibt: Dort gibt es keinen Teilnehmer, der als Absender dabeistünde
export function decodeChatMessage(payload) {
    let message;
    try {
        message = JSON.parse(new TextDecoder().decode(payload));
    } catch {
        return null;
    }
    const text = cleanChatText(message?.t === CHAT_TOPIC ? message.text : null);
    if (!text) return null;
    const name = cleanName(message.name);
    return { id: cleanId(message.id), text, ...(name ? { name } : {}) };
}

// Liest die Meldung des Servers, dass der Verfasser eine Nachricht entfernt hat. Liefert ihre
// Kennung, sonst null
export function decodeChatRemoval(payload) {
    try {
        const message = JSON.parse(new TextDecoder().decode(payload));
        return message?.t === CHAT_TOPIC ? cleanId(message.remove) : null;
    } catch {
        return null;
    }
}

// Die Antwort des Servers zum gespeicherten Chat als Nachrichten: { id, name, text, at }, dazu
// removable, wenn der Verfasser sie entfernen kann.
// Unbrauchbare Einträge fallen heraus
export function readStoredChat(data) {
    if (!Array.isArray(data?.messages)) return [];
    return data.messages.flatMap((entry) => {
        const id = cleanId(entry?.id);
        const text = cleanChatText(entry?.text);
        if (!id || !text) return [];
        const at = Number.isFinite(Date.parse(entry.at)) ? entry.at : undefined;
        return [{ id, name: cleanName(entry.name) || 'Gast', text, ...(at ? { at } : {}), ...(entry.removable === true ? { removable: true } : {}) }];
    });
}

// Die Frage nach dem Verlauf
export function encodeHistoryRequest() {
    return encode({ t: CHAT_HISTORY_TOPIC, ask: true });
}

// Der Verlauf als Liste von Paketen, mindestens eines: Auch „ich habe nichts" ist eine
// Antwort. `after` nennt die Nachricht, an die ein Paket anschließt. Nachrichten ohne
// Kennung (von einer noch offenen älteren Fassung der Seite) bleiben außen vor: Kämen sie
// von mehreren, stünden sie doppelt da
export function encodeChatHistory(messages) {
    const shared = messages.filter((message) => message.id).slice(-CHAT_HISTORY_MAX);
    const packets = [];
    let after = null;
    let part = [];
    let size = 0;
    const flush = () => {
        packets.push(encode({ t: CHAT_HISTORY_TOPIC, after, messages: part }));
        after = part.at(-1)?.id ?? null;
        part = [];
        size = 0;
    };
    for (const { id, name, text } of shared) {
        const bytes = encode({ id, name, text }).length + 1;
        if (part.length && size + bytes > HISTORY_PACKET_BYTES) flush();
        part.push({ id, name, text });
        size += bytes;
    }
    if (part.length || packets.length === 0) flush();
    return packets;
}

// Liest ein Paket zum Verlauf: { ask: true } ist die Frage danach, { after, messages } ein
// Stück davon. Null für alles andere; unbrauchbare Einträge fallen heraus
export function decodeChatHistory(payload) {
    let packet;
    try {
        packet = JSON.parse(new TextDecoder().decode(payload));
    } catch {
        return null;
    }
    if (packet?.t !== CHAT_HISTORY_TOPIC) return null;
    if (packet.ask === true) return { ask: true };
    if (!Array.isArray(packet.messages)) return null;
    const messages = packet.messages.slice(0, CHAT_HISTORY_MAX).flatMap((entry) => {
        const id = cleanId(entry?.id);
        const text = cleanChatText(entry?.text);
        return id && text ? [{ id, name: cleanName(entry.name) || 'Gast', text }] : [];
    });
    return { after: cleanId(packet.after), messages };
}

// Die Nachrichten des laufenden Meetings in ihrer Reihenfolge: { id, name, text }, bei
// gespeicherten dazu die Uhrzeit (at)
export function createChatLog() {
    let messages = [];
    // Entfernte kommen nicht zurück, auch wenn ein Nachzügler sie noch einmal schickt
    const removed = new Set();
    const indexOf = (id) => (id ? messages.findIndex((message) => message.id === id) : -1);
    return {
        get messages() {
            return messages;
        },
        // Hängt eine neue Nachricht an. Liefert false, wenn sie schon da ist
        add(message) {
            if (indexOf(message.id) >= 0 || removed.has(message.id)) return false;
            messages.push(message);
            return true;
        },
        // Fügt ein Stück Verlauf ein. Jede unbekannte Nachricht kommt hinter ihre Vorgängerin.
        // Die Uhrzeit spielt keine Rolle, denn die Uhren der Geräte gehen verschieden.
        // Liefert, wie viele neu waren
        merge({ after, messages: incoming }) {
            let position = indexOf(after) + 1;
            let added = 0;
            for (const message of incoming) {
                if (removed.has(message.id)) continue;
                const known = indexOf(message.id);
                if (known >= 0) {
                    position = known + 1;
                } else {
                    messages.splice(position, 0, message);
                    position += 1;
                    added += 1;
                }
            }
            return added;
        },
        // Nimmt eine Nachricht heraus. Liefert false, wenn sie nicht da war
        remove(id) {
            removed.add(id);
            const index = indexOf(id);
            if (index < 0) return false;
            messages.splice(index, 1);
            return true;
        },
        clear() {
            messages = [];
            removed.clear();
        },
    };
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
