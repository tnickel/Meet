import crypto from 'node:crypto';
import { AccessToken, DataPacket_Kind, RoomServiceClient } from 'livekit-server-sdk';

// LiveKit meldet einen unbekannten Raum mit diesem Fehlercode
export const isNotFound = (err) => err?.code === 'not_found';

// Was der Raum über sein Meeting weiß (seine Metadaten): sein Ende. Die Seite im Browser
// liest es beim Betreten und bei jeder Änderung (RoomMetadataChanged). So erfahren alle im
// Raum, wenn die Verwaltung den Zeitraum ändert, etwa ein laufendes Meeting verlängert
const roomMetadata = (endsAt) => JSON.stringify({ endsAt: new Date(endsAt).toISOString() });

export class LiveKitService {
    constructor({ url, publicUrl, apiKey, apiSecret, maxParticipants, limits: cfg }) {
        this.publicUrl = publicUrl;
        this.maxParticipants = maxParticipants;
        this.limits = cfg;
        this.apiKey = apiKey;
        this.apiSecret = apiSecret;
        this.client = new RoomServiceClient(url, apiKey, apiSecret);
    }

    // Legt den Raum an, falls er noch nicht existiert. LiveKit behandelt das als
    // idempotent: für einen vorhandenen Raum wird nichts verändert. endsAt: das Ende des
    // Meetings, das der Raum dann mitbekommt (siehe roomMetadata)
    async ensureRoom(code, endsAt) {
        await this.client.createRoom({
            name: code,
            maxParticipants: this.maxParticipants,
            emptyTimeout: this.limits.roomEmptyTimeout,
            departureTimeout: this.limits.roomDepartureTimeout,
            ...(endsAt ? { metadata: roomMetadata(endsAt) } : {}),
        });
    }

    // Bringt einem schon offenen Raum das (neue) Ende seines Meetings bei. Einen Raum, den
    // es nicht gibt (noch niemand drin, oder nach abgelaufener Zeit geschlossen), erreicht
    // es nicht: Er bekommt das Ende, sobald er wieder angelegt wird (ensureRoom)
    async setEndsAt(code, endsAt) {
        try {
            await this.client.updateRoomMetadata(code, roomMetadata(endsAt));
        } catch (err) {
            if (!isNotFound(err)) throw err;
        }
    }

    // Schickt eine Chatnachricht an alle, die gerade im Raum sind, im selben Format wie der
    // Chat im Browser (src/client/chat.js). Ist niemand drin, gibt es nichts zu tun
    async sendChat(code, { id, name, text }) {
        const payload = new TextEncoder().encode(JSON.stringify({ t: 'chat', id, name, text }));
        try {
            await this.client.sendData(code, payload, DataPacket_Kind.RELIABLE, { topic: 'chat' });
        } catch (err) {
            if (!isNotFound(err)) throw err;
        }
    }

    // Sagt allen im Raum, dass der Verfasser eine Chatnachricht entfernt hat. Die Seiten
    // glauben das nur dem Server, nicht anderen Teilnehmern
    async sendChatRemoval(code, id) {
        const payload = new TextEncoder().encode(JSON.stringify({ t: 'chat', remove: id }));
        try {
            await this.client.sendData(code, payload, DataPacket_Kind.RELIABLE, { topic: 'chat' });
        } catch (err) {
            if (!isNotFound(err)) throw err;
        }
    }

    async countParticipants(code) {
        let participants;
        try {
            participants = await this.client.listParticipants(code);
        } catch (err) {
            // Einen Raum, den es nicht (mehr) gibt, hat niemand betreten
            if (isNotFound(err)) return 0;
            throw err;
        }
        return participants.filter((participant) => participant.state !== 'DISCONNECTED').length;
    }

    // Wirft alle Teilnehmer raus. Ein schon nicht mehr vorhandener Raum gilt als gelöscht.
    async deleteRoom(code) {
        try {
            await this.client.deleteRoom(code);
        } catch (err) {
            if (!isNotFound(err)) throw err;
        }
    }

    // Zugangstoken nur für diesen einen Raum. Die Gültigkeit endet spätestens mit dem Meeting.
    async joinToken({ room, identity, name, ttlSeconds }) {
        const token = new AccessToken(this.apiKey, this.apiSecret, { identity, name, ttl: ttlSeconds });
        token.addGrant({
            roomJoin: true,
            room,
            canPublish: true,
            canSubscribe: true,
            canPublishData: true,
        });
        return token.toJwt();
    }

    static newIdentity() {
        return `p_${crypto.randomBytes(8).toString('hex')}`;
    }
}
