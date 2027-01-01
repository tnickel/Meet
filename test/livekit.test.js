import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { LiveKitService, isNotFound } from '../server/livekit.js';
import { limits } from '../server/config.js';
import { decodeChatMessage, decodeChatRemoval } from '../src/client/chat.js';

const API_KEY = 'devkey';
// Die Länge ist Mindestvoraussetzung der LiveKit-Bibliothek
const API_SECRET = 'meet-local-dev-secret-meet-local-dev-secret';

// Merkt sich die Aufrufe an LiveKit, statt sie hinzuschicken
function makeService({ participants = [] } = {}) {
    const service = new LiveKitService({
        url: 'http://127.0.0.1:7880',
        publicUrl: 'ws://localhost:7880',
        apiKey: API_KEY,
        apiSecret: API_SECRET,
        maxParticipants: 3,
        limits,
    });
    const calls = { created: [], deleted: [] };
    service.client = {
        createRoom: async (options) => calls.created.push(options),
        listParticipants: async () => participants,
        deleteRoom: async (name) => calls.deleted.push(name),
    };
    return { service, calls };
}

// Zerlegt ein Token und prüft die Unterschrift mit dem Geheimnis
function decodeToken(token) {
    const [header, payload, signature] = token.split('.');
    const expected = crypto.createHmac('sha256', API_SECRET).update(`${header}.${payload}`).digest('base64url');
    assert.equal(signature, expected, 'Token ist mit dem API-Secret unterschrieben');
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return { header: decode(header), payload: decode(payload) };
}

describe('LiveKitService', () => {
    it('legt einen Raum mit den Regeln des Projekts an', async () => {
        const { service, calls } = makeService();
        await service.ensureRoom('123456');
        assert.deepEqual(calls.created, [
            { name: '123456', maxParticipants: 3, emptyTimeout: 300, departureTimeout: 60 },
        ]);
    });

    it('gibt einem neu angelegten Raum das Ende seines Meetings mit', async () => {
        const { service, calls } = makeService();
        await service.ensureRoom('123456', Date.parse('2026-12-13T15:00:00Z'));
        assert.equal(calls.created[0].metadata, '{"endsAt":"2026-12-13T15:00:00.000Z"}');
    });

    it('bringt einem offenen Raum ein neues Ende bei; einen nicht vorhandenen lässt das kalt', async () => {
        const { service } = makeService();
        const updates = [];
        service.client.updateRoomMetadata = async (name, metadata) => updates.push([name, metadata]);
        await service.setEndsAt('123456', Date.parse('2026-12-13T16:00:00Z'));
        assert.deepEqual(updates, [['123456', '{"endsAt":"2026-12-13T16:00:00.000Z"}']]);

        service.client.updateRoomMetadata = async () => {
            throw Object.assign(new Error('room not found'), { code: 'not_found' });
        };
        // Der Raum wird beim nächsten Beitritt mit dem richtigen Ende angelegt
        await service.setEndsAt('123456', Date.parse('2026-12-13T16:00:00Z'));

        service.client.updateRoomMetadata = async () => {
            throw new Error('connection refused');
        };
        await assert.rejects(service.setEndsAt('123456', Date.now()), /connection refused/);
    });

    it('zählt nur Verbundene', async () => {
        const { service } = makeService({
            participants: [{ state: 'ACTIVE' }, { state: 'DISCONNECTED' }, { state: 'JOINING' }],
        });
        assert.equal(await service.countParticipants('123456'), 2);
    });

    it('zählt in einem Raum, den es nicht gibt, niemanden', async () => {
        const { service } = makeService();
        service.client.listParticipants = async () => {
            throw Object.assign(new Error('room not found'), { code: 'not_found' });
        };
        assert.equal(await service.countParticipants('123456'), 0);
        service.client.listParticipants = async () => {
            throw new Error('connection refused');
        };
        await assert.rejects(service.countParticipants('123456'), /connection refused/);
    });

    it('behandelt einen längst gelöschten Raum als gelöscht', async () => {
        const { service, calls } = makeService();
        service.client.deleteRoom = async (name) => {
            calls.deleted.push(name);
            throw Object.assign(new Error('room not found'), { code: 'not_found' });
        };
        await service.deleteRoom('123456');
        assert.deepEqual(calls.deleted, ['123456']);
    });

    it('reicht andere Fehler beim Löschen weiter', async () => {
        const { service } = makeService();
        service.client.deleteRoom = async () => {
            throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
        };
        await assert.rejects(service.deleteRoom('123456'), /connection refused/);
    });

    it('stellt ein Token nur für diesen einen Raum aus', async () => {
        const { service } = makeService();
        const before = Math.floor(Date.now() / 1000);
        const token = await service.joinToken({ room: '123456', identity: 'p_abc', name: 'Anna', ttlSeconds: 300 });
        const { header, payload } = decodeToken(token);

        assert.equal(header.alg, 'HS256');
        assert.equal(payload.iss, API_KEY);
        assert.equal(payload.sub, 'p_abc');
        assert.equal(payload.name, 'Anna');
        // Ausgestellt ab jetzt, gültig für die verlangte Zeit
        assert.ok(payload.nbf >= before - 1 && payload.nbf <= before + 1);
        assert.equal(payload.exp - payload.nbf, 300);
        // Genau die Rechte eines Gasts: hinein, senden, empfangen, Chat. Keine Verwaltung.
        assert.deepEqual(payload.video, {
            roomJoin: true,
            room: '123456',
            canPublish: true,
            canSubscribe: true,
            canPublishData: true,
        });
        assert.equal(payload.metadata, undefined);
    });

    it('erkennt nur den LiveKit-Fehlercode für fehlende Räume', () => {
        assert.equal(isNotFound({ code: 'not_found' }), true);
        assert.equal(isNotFound(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), false);
        assert.equal(isNotFound(undefined), false);
        assert.equal(isNotFound(null), false);
    });

    it('vergibt zufällige, nicht ratbare Identitäten', () => {
        const identities = new Set(Array.from({ length: 1000 }, () => LiveKitService.newIdentity()));
        assert.equal(identities.size, 1000);
        for (const identity of identities) assert.match(identity, /^p_[0-9a-f]{16}$/);
    });
});

describe('LiveKitService: Chat in den Raum geben', () => {
    it('schickt die Nachricht im Format des Browser-Chats; einen leeren Raum lässt das kalt', async () => {
        const { service } = makeService();
        const sent = [];
        service.client.sendData = async (room, data, _kind, options) => sent.push([room, decodeChatMessage(data), options.topic]);
        await service.sendChat('12345678', { id: 'a-1', name: 'Kira', text: 'Hallo', at: 'x' });
        assert.deepEqual(sent, [['12345678', { id: 'a-1', text: 'Hallo', name: 'Kira' }, 'chat']]);

        service.client.sendData = async () => {
            throw Object.assign(new Error('weg'), { code: 'not_found' });
        };
        await service.sendChat('12345678', { id: 'a-1', name: 'Kira', text: 'Hallo' });
    });

    it('meldet eine entfernte Nachricht', async () => {
        const { service } = makeService();
        const sent = [];
        service.client.sendData = async (room, data, _kind, options) => sent.push([room, decodeChatRemoval(data), options.topic]);
        await service.sendChatRemoval('12345678', 'a-1');
        assert.deepEqual(sent, [['12345678', 'a-1', 'chat']]);
    });
});
