import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig, configProblems, limits } from '../server/config.js';

// Vollständige, gültige Werte als Ausgangspunkt
const base = {
    ADMIN_PASSWORD_HASH: 'scrypt$16384$8$1$00$00',
    SESSION_SECRET: 's'.repeat(48),
    LIVEKIT_API_KEY: 'devkey',
    LIVEKIT_API_SECRET: 'geheim-geheim-geheim-geheim',
};

describe('loadConfig', () => {
    it('liefert die Werte für den lokalen Betrieb', () => {
        const config = loadConfig(base);
        assert.equal(config.port, 3005);
        assert.equal(config.baseUrl, 'http://localhost:3005');
        assert.equal(config.bind, '127.0.0.1');
        assert.equal(config.secureCookies, false);
        assert.equal(config.trustProxy, false);
        assert.deepEqual(
            { url: config.livekit.url, publicUrl: config.livekit.publicUrl, apiKey: config.livekit.apiKey },
            { url: 'http://127.0.0.1:7880', publicUrl: 'ws://localhost:7880', apiKey: 'devkey' },
        );
        assert.equal(config.adminUser, 'admin');
        assert.equal(config.adminPasswordHash, base.ADMIN_PASSWORD_HASH);
        assert.equal(config.maxParticipants, 20);
        assert.equal(config.limits, limits);
        assert.deepEqual(config.issues, []);
    });

    it('leitet beim Server-Betrieb mit HTTPS die abhängigen Werte ab', () => {
        const config = loadConfig({ ...base, BASE_URL: 'https://meet.example' });
        assert.equal(config.baseUrl, 'https://meet.example');
        assert.equal(config.secureCookies, true);
        assert.equal(config.trustProxy, true);
        // Der Browser erreicht LiveKit über dieselbe Adresse
        assert.equal(config.livekit.publicUrl, 'wss://meet.example');
        // Auch ohne HOST nur auf localhost: nginx auf demselben Server leitet weiter, und
        // von außen erreichbar fiele das Backend hinter der Firewall zurück
        assert.equal(config.bind, '127.0.0.1');
    });

    it('wechselt die Lausch-Adresse nur, wenn HOST ausdrücklich gesetzt ist', () => {
        assert.equal(loadConfig({ ...base, BASE_URL: 'https://meet.example' }).bind, '127.0.0.1');
        assert.equal(loadConfig({ ...base, BASE_URL: 'https://meet.example', HOST: '0.0.0.0' }).bind, '0.0.0.0');
    });

    it('akzeptiert eigene Werte für LiveKit-Adresse, Bindung und Nutzer', () => {
        const config = loadConfig({
            ...base,
            BASE_URL: 'https://meet.example',
            HOST: '127.0.0.1',
            TRUST_PROXY: 'false',
            LIVEKIT_PUBLIC_URL: 'wss://media.example',
            LIVEKIT_URL: 'http://livekit:7880',
            ADMIN_USER: 'chef',
            MAX_PARTICIPANTS: '3',
            DATA_DIR: 'D:/daten/meet',
        });
        assert.equal(config.bind, '127.0.0.1');
        assert.equal(config.trustProxy, false);
        assert.equal(config.livekit.publicUrl, 'wss://media.example');
        assert.equal(config.livekit.url, 'http://livekit:7880');
        assert.equal(config.adminUser, 'chef');
        assert.equal(config.maxParticipants, 3);
        // absolute Pfade bleiben, wie sie sind
        assert.equal(config.dataDir.includes('daten'), true);
    });

    it('begrenzt Port und Personenzahl auf sinnvolle Werte', () => {
        for (const [PORT, expected] of [
            ['abc', 3005],
            ['0', 1],
            ['-5', 1],
            ['70000', 65535],
            ['4000', 4000],
        ]) {
            assert.equal(loadConfig({ ...base, PORT }).port, expected, `PORT=${PORT}`);
        }
        for (const [MAX_PARTICIPANTS, expected] of [
            ['9', 9],
            ['20', 20],
            ['50', 20],
            ['1', 2],
            ['0', 2],
            ['abc', 20],
        ]) {
            assert.equal(loadConfig({ ...base, MAX_PARTICIPANTS }).maxParticipants, expected, `MAX_PARTICIPANTS=${MAX_PARTICIPANTS}`);
        }
    });

    it('meldet eine ungültige BASE_URL statt stumm zu laufen', () => {
        const config = loadConfig({ ...base, BASE_URL: 'meet.example' });
        assert.equal(config.baseUrl, 'http://localhost:3005');
        assert.deepEqual(configProblems(config), ['BASE_URL ist keine gültige Adresse: meet.example']);
    });
});

describe('configProblems', () => {
    it('ist bei vollständigen Einstellungen leer', () => {
        assert.deepEqual(configProblems(loadConfig({ ...base, BASE_URL: 'https://meet.example' })), []);
    });

    it('nennt jeden fehlenden Wert mit Hinweis, wie er entsteht', () => {
        const problems = configProblems(loadConfig({}));
        assert.equal(problems.length, 3);
        assert.match(problems[0], /ADMIN_PASSWORD_HASH fehlt.*npm run hash-password/);
        assert.match(problems[1], /SESSION_SECRET fehlt.*npm run setup/);
        assert.match(problems[2], /LIVEKIT_API_KEY \/ LIVEKIT_API_SECRET fehlen/);
    });

    it('verweigert den Start bei einem Hash, der kein Passwort annimmt', () => {
        // So sieht der Hash aus, nachdem Docker Compose alles nach einem $ ersetzt hat
        for (const ADMIN_PASSWORD_HASH of ['scrypt1638481', 'scrypt$16384$8$1$ab', 'scrypt$16384$8$1$ab$cd$ef']) {
            const problems = configProblems(loadConfig({ ...base, ADMIN_PASSWORD_HASH }));
            assert.equal(problems.length, 1, ADMIN_PASSWORD_HASH);
            assert.match(problems[0], /ADMIN_PASSWORD_HASH hat nicht die Form scrypt\$N\$r\$p\$salz\$hash/);
            assert.match(problems[0], /einfache Anführungszeichen/);
        }
    });

    it('verlangt ein ausreichend langes Sitzungsgeheimnis', () => {
        assert.match(configProblems(loadConfig({ ...base, SESSION_SECRET: 'kurz' }))[0], /SESSION_SECRET/);
        assert.equal(configProblems(loadConfig({ ...base, SESSION_SECRET: 'x'.repeat(32) })).length, 0);
    });

    it('beanstandet ungültige Adressen', () => {
        const config = loadConfig({ ...base, LIVEKIT_PUBLIC_URL: 'ws://', LIVEKIT_URL: 'http://' });
        const problems = configProblems(config);
        assert.equal(problems.length, 2);
        assert.match(problems[0], /Ungültige Adresse in der Konfiguration: http:\/\/$/);
        assert.match(problems[1], /Ungültige Adresse in der Konfiguration: ws:\/\/$/);
    });
});
