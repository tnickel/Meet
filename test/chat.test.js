import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHAT_MAX_LENGTH, CHAT_TOPIC, cleanChatText, createUnread, decodeChatMessage, encodeChatMessage } from '../src/client/chat.js';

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
        const payload = encodeChatMessage('Bis gleich ☕');
        assert.equal(payload instanceof Uint8Array, true);
        assert.deepEqual(decodeChatMessage(payload), { text: 'Bis gleich ☕' });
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
