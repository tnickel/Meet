// Qualitätsstufen: Die Kamera wird in mehreren Größen zugleich gesendet, und jeder
// bekommt davon die Stufe, die zu der Kachel passt, in der er sie sieht – ohne
// Unterbrechung. Die Kunstkamera der Tests hat 640 × 360, also zwei Stufen. Eine Webcam
// mit 720p oder mehr hat drei: 320 × 180, 640 × 360 und die volle Größe (gemessen am
// 13.12.2026 mit einer nachgebauten 1280 × 720-Kamera; hier nicht geprüft, weil die
// Kunstkamera kleiner ist).
//
// Nicht prüfbar hier: der LiveKit-Server gibt einem Teilnehmer eine kleinere Stufe, wenn
// dessen Leitung zu wenig hergibt. Auf dem eigenen Rechner gibt es keinen Engpass, und
// die Drossel der Debug-Schnittstelle erreicht die Leitung für Ton und Bild nicht.

import { bannerText, connectionState, overlayTitle, sleep } from './helfer.mjs';

export const title = 'Qualitätsstufen';

// Die Breite des Bildes, das diese Seite von einer Person empfängt (0, wenn keines da ist)
const widthOf = (page, name) =>
    `[...document.querySelectorAll('#tiles .tile:not(.tile-screen)')].find((el) => el.querySelector('.tile-name')?.textContent === ${JSON.stringify(name)})?.querySelector('video')?.videoWidth ?? 0`;
const screenWidthOf = (page) => `document.querySelector('#tiles .tile-screen video')?.videoWidth ?? 0`;

// Die Spur einer Person mit dieser Herkunft, wie der LiveKit-Server sie führt: ob sie
// mehrere Stufen hat und welche Größen diese haben
async function trackOnServer(env, code, name, source) {
    const person = (await env.participants(code)).find((candidate) => candidate.name === name);
    const track = person?.tracks
        .map((candidate) => (typeof candidate.toJson === 'function' ? candidate.toJson() : candidate))
        .find((candidate) => candidate.source === source);
    if (!track) return null;
    return { simulcast: track.simulcast === true, sizes: (track.layers ?? []).map((layer) => `${layer.width}x${layer.height}`) };
}

export async function run({ env, t, check }) {
    // Wartet, bis der Zustand eintritt, und macht daraus eine Prüfung. Tritt er nicht ein,
    // gilt nur diese Prüfung als nicht bestanden; die Gruppe läuft weiter
    const arrives = async (name, page, expression) => {
        try {
            await page.waitFor(expression, { timeout: 20_000, label: name });
            check(name, true);
            return true;
        } catch (error) {
            check(name, false, error.message);
            return false;
        }
    };
    // Nichts deutet auf eine Störung hin: Anzeige grün, kein Hinweis-Fenster, kein Banner.
    // (Die drei Helfer liefern Versprechen: ohne await käme hier Unsinn heraus)
    const stateOf = async (page) => {
        const level = (await connectionState(page))?.level;
        const banner = await bannerText(page);
        const overlay = await overlayTitle(page);
        return { calm: level === 'green' && !banner && !overlay, text: `${level ?? 'ohne Anzeige'}${banner ? `, Banner: ${banner}` : ''}${overlay ? `, Fenster: ${overlay}` : ''}` };
    };
    const undisturbed = async (name) => {
        const here = await stateOf(ben);
        const there = await stateOf(anna);
        check(name, here.calm && there.calm, `Ben: ${here.text} / Anna: ${there.text}`);
    };

    const meeting = await env.createMeeting({ title: 'Kundentermin', minutes: 30 });
    const { page: anna } = await t.enter('Anna', meeting.code);
    const { page: ben } = await t.enter('Ben', meeting.code);
    await ben.waitFor(`${widthOf(ben, 'Anna')} > 0`, { label: 'Ben empfängt Annas Bild' });
    await anna.waitFor(`${widthOf(anna, 'Ben')} > 0`, { label: 'Anna empfängt Bens Bild' });

    // ─── Was gesendet wird ───
    // Der Server kennt eine Stufe erst, nachdem er Bilder von ihr bekommen hat
    const listed = async (name, people, source, expected) => {
        const deadline = Date.now() + 20_000;
        let seen = [];
        while (Date.now() < deadline) {
            seen = await Promise.all(people.map((person) => trackOnServer(env, meeting.code, person, source)));
            if (seen.every((track) => track?.simulcast && expected.every((size) => track.sizes.includes(size)))) break;
            await sleep(500);
        }
        check(name, seen.every((track) => track?.simulcast && expected.every((size) => track.sizes.includes(size))), seen.map((track) => track?.sizes.join(', ') || 'fehlend').join(' / '));
    };
    await listed('der Meeting-Server führt beide Kameras mit zwei Stufen: 320x180 und 640x360', ['Anna', 'Ben'], 'CAMERA', ['320x180', '640x360']);

    // ─── Was ankommt, je nach Größe der Kachel ───
    // Bens Fenster ist 1280 px breit, die Kachel für Anna knapp 620 px
    await arrives('ein großes Fenster bekommt die große Stufe (640x360)', ben, `${widthOf(ben, 'Anna')} === 640`);

    await ben.setViewport(500, 360);
    await arrives('ein kleines Fenster bekommt die kleine Stufe (320x180)', ben, `${widthOf(ben, 'Anna')} === 320`);
    await undisturbed('der Wechsel unterbricht die Verbindung nicht: Anzeige grün, kein Hinweis');

    await ben.setViewport(1280, 820);
    await arrives('wieder groß: wieder die große Stufe', ben, `${widthOf(ben, 'Anna')} === 640`);

    // ─── Geteilter Bildschirm ───
    await anna.click('#toggle-screen');
    await arrives('der geteilte Bildschirm kommt in voller Größe an (1280x720)', ben, `${screenWidthOf(ben)} === 1280`);
    await listed('der geteilte Bildschirm hat zwei Stufen: 640x360 und 1280x720', ['Anna'], 'SCREEN_SHARE', ['640x360', '1280x720']);
    // Daneben sind die Kacheln klein: die Kamera kommt nun in der kleinen Stufe
    await arrives('während jemand den Bildschirm teilt, kommt die Kamera in der kleinen Stufe an', ben, `${widthOf(ben, 'Anna')} === 320`);
    await undisturbed('auch mit geteiltem Bildschirm: Anzeige grün, kein Hinweis');
}
