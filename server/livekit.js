import crypto from 'node:crypto';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

// LiveKit meldet einen unbekannten Raum mit diesem Fehlercode
export const isNotFound = (err) => err?.code === 'not_found';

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
    // idempotent: für einen vorhandenen Raum wird nichts verändert.
    async ensureRoom(code) {
        await this.client.createRoom({
            name: code,
            maxParticipants: this.maxParticipants,
            emptyTimeout: this.limits.roomEmptyTimeout,
            departureTimeout: this.limits.roomDepartureTimeout,
        });
    }

    async countParticipants(code) {
        const participants = await this.client.listParticipants(code);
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
