import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    CHAT_HISTORY_MAX,
    CHAT_HISTORY_TOPIC,
    CHAT_MAX_LENGTH,
    CHAT_TOPIC,
    cleanChatText,
    createChatLog,
    createUnread,
    decodeChatHistory,
    decodeChatMessage,
    decodeChatRemoval,
    encodeChatHistory,
    encodeChatMessage,
    encodeHistoryRequest,
    readStoredChat,
} from '../src/client/chat.js';

describe('Chatnachrichten', () => {
    it('säubert den Text und kürzt nach Zeichen', () => {
        assert.equal(cleanChatText('  Hallo zusammen!  '), 'Hallo zusammen!');
        assert.equal(cleanChatText('   '), '');
        assert.equal(cleanChatText(undefined), '');
        assert.equal(cleanChatText(42), '');
        assert.equal(cleanChatText('a'.repeat(600)).length, CHAT_MAX_LENGTH);
        // Kürzen nach UTF-16-Einheiten liefe ein Emoji entzwei
        assert.equal(cleanChatText('😀'.repeat(501)), '😀'.repeat(500));
        assert.equal(cleanChatText(`${'x'.repeat(498)} 😀😀`), `${'x'.repeat(498)} 😀`);
    });

    it('packt eine Nachricht und liest sie wieder aus', () => {
        const payload = encodeChatMessage('Bis gleich ☕', 'a-1');
        assert.equal(payload instanceof Uint8Array, true);
        assert.deepEqual(decodeChatMessage(payload), { id: 'a-1', text: 'Bis gleich ☕' });
        // Ohne brauchbare Kennung (ältere Fassung der Seite) kommt der Text trotzdem an
        assert.deepEqual(decodeChatMessage(encodeChatMessage('Hallo')), { id: null, text: 'Hallo' });
        assert.deepEqual(decodeChatMessage(encodeChatMessage('Hallo', '<b>')), { id: null, text: 'Hallo' });
        // Das Paket trägt das Thema auch im Inhalt
        assert.equal(JSON.parse(new TextDecoder().decode(payload)).t, CHAT_TOPIC);
    });

    it('überliest alles, was keine Chatnachricht ist', () => {
        assert.equal(decodeChatMessage(new TextEncoder().encode('{ kaputt')), null);
        assert.equal(decodeChatMessage(new TextEncoder().encode(JSON.stringify({ t: 'anderes', text: 'x' }))), null);
        assert.equal(decodeChatMessage(new TextEncoder().encode(JSON.stringify({ t: CHAT_TOPIC }))), null);
        assert.equal(decodeChatMessage(new TextEncoder().encode(JSON.stringify({ t: CHAT_TOPIC, text: 42 }))), null);
        assert.equal(decodeChatMessage(new TextEncoder().encode(JSON.stringify({ t: CHAT_TOPIC, text: '   ' }))), null);
        assert.equal(decodeChatMessage(new TextEncoder().encode('null')), null);
        assert.equal(decodeChatMessage(undefined), null);
    });

    it('kürzt auch empfangene Nachrichten, falls jemand sie ohne Begrenzung schickt', () => {
        const long = decodeChatMessage(encodeChatMessage('y'.repeat(800)));
        assert.equal(long.text.length, CHAT_MAX_LENGTH);
    });

    it('zählt ungelesene Nachrichten bis zum Öffnen des Chats', () => {
        const unread = createUnread();
        assert.equal(unread.count, 0);
        unread.add();
        unread.add();
        assert.equal(unread.count, 2);
        unread.reset();
        assert.equal(unread.count, 0);
    });
});

describe('Chatverlauf für alle, die dazu- oder zurückkommen', () => {
    const entry = (id, text = `Text ${id}`) => ({ id, name: 'Anna', text });
    const ids = (log) => log.messages.map((message) => message.id).join();
    const send = (from, to) => {
        for (const packet of encodeChatHistory(from.messages)) to.merge(decodeChatHistory(packet));
    };
    const logWith = (...list) => {
        const log = createChatLog();
        for (const id of list) log.add(entry(id));
        return log;
    };

    it('überträgt den Verlauf vollständig und in der Reihenfolge', () => {
        const back = createChatLog();
        send(logWith('a', 'b', 'c'), back);
        assert.deepEqual(back.messages, [entry('a'), entry('b'), entry('c')]);
    });

    it('zeigt nichts doppelt, wenn mehrere den Verlauf schicken', () => {
        const back = createChatLog();
        send(logWith('a', 'b', 'c'), back);
        send(logWith('b', 'c'), back);
        send(logWith('a', 'b', 'c'), back);
        assert.equal(ids(back), 'a,b,c');
        assert.equal(back.add(entry('b')), false);
    });

    it('stellt den Verlauf vor Nachrichten, die schon eingetroffen sind, und füllt Lücken', () => {
        const back = logWith('d');
        send(logWith('a', 'b', 'c'), back);
        assert.equal(ids(back), 'a,b,c,d');
        const gap = logWith('a', 'd');
        send(logWith('a', 'b', 'c', 'd'), gap);
        assert.equal(ids(gap), 'a,b,c,d');
    });

    it('teilt einen langen Verlauf auf Pakete auf, die in die Leitung passen', () => {
        const long = createChatLog();
        for (let i = 0; i < 60; i += 1) long.add(entry(`n${i}`, '😀'.repeat(500)));
        const packets = encodeChatHistory(long.messages);
        assert.ok(packets.length > 1);
        assert.ok(packets.every((packet) => packet.length < 15_000));
        const back = logWith('neu');
        send(long, back);
        assert.equal(ids(back), `${ids(long)},neu`);
    });

    it('schickt höchstens die neuesten Nachrichten und keine ohne Kennung', () => {
        const log = createChatLog();
        for (let i = 0; i < CHAT_HISTORY_MAX + 3; i += 1) log.add(entry(`n${i}`));
        log.add({ id: null, name: 'Alt', text: 'ohne Kennung' });
        const back = createChatLog();
        send(log, back);
        assert.equal(back.messages.length, CHAT_HISTORY_MAX);
        assert.equal(back.messages[0].id, 'n3');
    });

    it('antwortet auch ohne Verlauf, damit niemand weiter fragt', () => {
        const packets = encodeChatHistory([]);
        assert.equal(packets.length, 1);
        assert.deepEqual(decodeChatHistory(packets[0]), { after: null, messages: [] });
        assert.deepEqual(decodeChatHistory(encodeHistoryRequest()), { ask: true });
    });

    it('überliest Unbrauchbares und kürzt, was zu lang ist', () => {
        const packet = (content) => new TextEncoder().encode(JSON.stringify(content));
        assert.equal(decodeChatHistory(undefined), null);
        assert.equal(decodeChatHistory(encodeChatMessage('Hallo', 'a')), null);
        assert.equal(decodeChatHistory(packet({ t: CHAT_HISTORY_TOPIC, messages: 'x' })), null);
        const { messages } = decodeChatHistory(
            packet({ t: CHAT_HISTORY_TOPIC, messages: [null, { id: 'a' }, { id: '<b>', text: 'x' }, { id: 'c', name: 'n'.repeat(90), text: 'y'.repeat(900) }, { id: 'd', text: 'z' }] }),
        );
        assert.deepEqual(messages, [
            { id: 'c', name: 'n'.repeat(40), text: 'y'.repeat(CHAT_MAX_LENGTH) },
            { id: 'd', name: 'Gast', text: 'z' },
        ]);
    });

    it('ist nach dem Leeren weg', () => {
        const log = logWith('a');
        log.clear();
        assert.equal(log.messages.length, 0);
    });
});

describe('Gespeicherter Chat permanenter Meetings', () => {
    it('liest die Antwort des Servers und lässt Unbrauchbares weg', () => {
        const at = '2026-12-13T14:00:00.000Z';
        const messages = [{ id: 'a-1', name: 'Kira', text: 'Hallo', at }, { id: 'a-2', name: '', text: 'ohne Namen', at: 'x' }, { id: '!', text: 'x' }, { id: 'a-3', text: ' ' }, null];
        assert.deepEqual(readStoredChat({ messages }), [{ id: 'a-1', name: 'Kira', text: 'Hallo', at }, { id: 'a-2', name: 'Gast', text: 'ohne Namen' }]);
        for (const broken of [null, {}, { messages: 'x' }]) assert.deepEqual(readStoredChat(broken), []);
    });

    it('liest, dass eine Nachricht entfernt wurde, und holt sie nicht zurück', () => {
        const packet = (value) => new TextEncoder().encode(JSON.stringify(value));
        assert.equal(decodeChatRemoval(packet({ t: CHAT_TOPIC, remove: 'a-1' })), 'a-1');
        assert.equal(decodeChatMessage(packet({ t: CHAT_TOPIC, remove: 'a-1' })), null);
        for (const other of [{ t: CHAT_TOPIC, id: 'a-1', text: 'x' }, { t: 'x', remove: 'a-1' }, null]) assert.equal(decodeChatRemoval(packet(other)), null);

        const log = createChatLog();
        const message = { id: 'a-1', name: 'Kira', text: 'Hallo' };
        log.add(message);
        assert.equal(log.remove('a-1'), true);
        assert.equal(log.remove('a-1'), false);
        assert.equal(log.add(message), false);
        assert.equal(log.merge({ after: null, messages: [message] }), 0);
        log.clear();
        assert.equal(log.add(message), true);
    });

    it('übernimmt den Namen einer Nachricht, die der Server weitergibt', () => {
        const payload = new TextEncoder().encode(JSON.stringify({ t: CHAT_TOPIC, id: 'a-1', name: ' Kira ', text: 'Hallo' }));
        assert.deepEqual(decodeChatMessage(payload), { id: 'a-1', text: 'Hallo', name: 'Kira' });
    });
});
