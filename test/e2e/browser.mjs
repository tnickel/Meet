// Ein echter Browser (Chrome, unsichtbar) zum Bedienen der Seiten, gesteuert über die
// Debug-Schnittstelle (CDP). Für jeden Teilnehmer eine eigene Instanz: ein zweites Tab
// im selben Browser gilt als Hintergrund-Tab, und dessen Video steht still.
// Kamera, Mikrofon und Bildschirm sind Kunstbilder von einer Zeichenfläche. Die echten
// Geräte des Rechners werden nie angesprochen.

import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Steht im Profilordner jeder hier gestarteten Instanz. Beendet werden nur Prozesse
// mit diesem Merkmal, nie alle chrome.exe: der eigene Browser des Nutzers läuft vielleicht.
export const PROFILE_MARKER = 'meet-e2e-profil';

const CHROME =
    process.env.CHROME_PATH ||
    (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'google-chrome');
const IPHONE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `npm run test:e2e -- --starke-karte` schickt die Test-Browser auf die leistungsstarke
// Grafikkarte des Rechners (--force_high_performance_gpu, gemessen am 14.12.2026: RTX 4070 statt
// der kleinen AMD-Einheit) und zwingt die Hintergrund-Erkennung zu MODNet. Sonst rechnet sie
// mit MediaPipe auf dem Prozessor: der Lauf ist dann auf jedem Rechner gleich schnell und
// gleich ausgefallen
export const STARKE_KARTE = process.argv.includes('--starke-karte');
export const HINTERGRUND_STUFE = STARKE_KARTE ? 'modnet' : 'mediapipe';

// Läuft in jedem Tab noch vor dem Seitenprogramm: ersetzt Kamera, Mikrofon und
// Bildschirm. window.__meetE2E steuert die Kunstgeräte aus den Tests:
//   name        steht im Kamerabild,
//   farbton     Farbton des Hintergrunds im Kamerabild (0 bis 359; sonst aus dem Namen),
//   muster      feines Schachbrett im Hintergrund des Kamerabilds, damit ein
//               Weichzeichner messbar wird (Voreinstellung an),
//   verweigern  lässt getUserMedia scheitern: true für alles, 'audio' nur das Mikrofon,
//               'video' nur die Kamera (wie ein Browser ohne Freigabe),
//   anzeige     die aktuelle Bildschirm-Spur (etwa für die Leiste des Browsers),
//   bildschirmTon  false: der Bildschirm liefert keinen Ton mit, auch wenn die Seite ihn
//               anfordert (wie ein Browser oder Nutzer ohne Häkchen für den Ton),
//   mikrofonLaut true: das Kunstmikrofon liefert einen Ton (sonst Stille), etwa für die
//               Anzeige im Gerätefenster, ob das Mikrofon etwas aufnimmt,
//   kopie       der zuletzt kopierte Text (die Zwischenablage des Tests ist eine eigene:
//               der Test überschreibt nichts, was im echten Zwischenspeicher steht),
//   kopieVerweigern  true: das Kopieren scheitert, wie ohne Erlaubnis des Browsers,
//   vollbildVerweigern  true: die Vollbild-Anfrage scheitert. Das Vollbild selbst ist
//               eine Nachbildung (der Test-Browser kennt keines, siehe unten),
//   netz        Störquelle für die Verbindungsanzeige: null (ausgeschaltet) oder
//               { antwortzeit: Millisekunden, verlust: Prozent der Pakete }. Sie verbiegt
//               die Verbindungsstatistik des Browsers für die Seite, als wäre die Leitung
//               für Ton und Bild schlecht,
//   spuren      alle herausgegebenen Spuren, um ihr Ende zu prüfen
// Die Schalter „Drosseln" und „Offline" der Debug-Schnittstelle taugen dafür nicht: Sie
// betreffen nur Anfragen der Webseite, nicht die Leitung für Ton und Bild (gemessen am
// 13.12.2026: 32 s „offline" ohne eine Unterbrechung).
const SYNTHETIC_MEDIA = String.raw`
(() => {
    // Die Stufe der Hintergrund-Erkennung steht für den ganzen Lauf fest (HINTERGRUND_STUFE in
    // browser.mjs), damit sie nicht von der Grafikkarte des Rechners abhängt, auf dem er läuft
    try {
        localStorage.setItem('meet:hintergrund-stufe', '__MEET_STUFE__');
    } catch {}
    const e2e = (window.__meetE2E = { anzeige: null, bildschirmTon: true, verweigern: false, abruf: 0, name: 'Gast', farbton: null, muster: true, netz: null, spuren: [], kopie: '', kopieVerweigern: false, vollbildVerweigern: false });
    const merken = (stream) => {
        for (const track of stream.getTracks()) e2e.spuren.push(track);
        return stream;
    };

    // Die Zwischenablage des Tests: nimmt den Text auf (e2e.kopie) und scheitert auf
    // Wunsch (e2e.kopieVerweigern). So bleibt der echte Zwischenspeicher des Rechners unberührt
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
            writeText: async (text) => {
                if (e2e.kopieVerweigern) throw new DOMException('Kopieren nicht erlaubt', 'NotAllowedError');
                e2e.kopie = String(text);
            },
        },
    });

    // Vollbild: Der fensterlose Test-Browser verweigert das echte Vollbild, auch nach einem
    // Klick („not granted", gemessen am 13.12.2026 mit HeadlessChrome 158). Die Seite bekommt
    // hier eine Nachbildung der Schnittstelle: Sie merkt sich das Element als
    // document.fullscreenElement und meldet den Wechsel wie der Browser. Das Aussehen im
    // echten Vollbild lässt sich so nicht prüfen, den Ablauf schon. e2e.vollbildVerweigern
    // lässt die Anfrage scheitern, wie ein Browser, der sie ablehnt
    let vollbild = null;
    const vollbildWechsel = () => document.dispatchEvent(new Event('fullscreenchange'));
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => vollbild });
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
        configurable: true,
        value() {
            if (e2e.vollbildVerweigern) return Promise.reject(new TypeError('not granted'));
            vollbild = this;
            vollbildWechsel();
            return Promise.resolve();
        },
    });
    Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value() {
            vollbild = null;
            vollbildWechsel();
            return Promise.resolve();
        },
    });
    const farbton = (text) => {
        let zahl = 0;
        for (const zeichen of text) zahl = (zahl * 31 + zeichen.charCodeAt(0)) >>> 0;
        return zahl % 360;
    };

    // Kamerabild: farbiger Verlauf mit einer gezeichneten Person; sie wiegt sich, damit
    // Bilder entstehen. Auf Wunsch liegt ein feines Schachbrett im Hintergrund: Ein
    // Weichzeichner macht daraus eine glatte Fläche, daran lässt er sich an dem Bild
    // messen, das die anderen empfangen.
    // Die Person hat Hautton, Haare und Pullover, denn die Hintergrund-Erkennung (MediaPipe)
    // nimmt eine bloße weiße Silhouette kaum als Person: Sie ließ die Silhouette vor einem
    // Hintergrundbild stark durchscheinen. Diese Figur erkennt sie als Person und lässt
    // sie stehen, wenn auch an den Rändern halb durchscheinend (gemessen am 13.12.2026).
    // Ein echter Mensch ist sie deshalb trotzdem nicht
    const kamera = () => {
        const breite = 640;
        const hoehe = 360;
        const canvas = document.createElement('canvas');
        canvas.width = breite;
        canvas.height = hoehe;
        const ctx = canvas.getContext('2d');
        const farbe = typeof e2e.farbton === 'number' ? e2e.farbton : farbton(e2e.name);
        const muster = e2e.muster !== false;
        let winkel = 0;
        const malen = () => {
            winkel += 0.03;
            const verlauf = ctx.createLinearGradient(0, 0, breite, hoehe);
            verlauf.addColorStop(0, 'hsl(' + farbe + ' 42% 30%)');
            verlauf.addColorStop(1, 'hsl(' + ((farbe + 70) % 360) + ' 48% 13%)');
            ctx.fillStyle = verlauf;
            ctx.fillRect(0, 0, breite, hoehe);
            if (muster) {
                ctx.fillStyle = 'rgba(255,255,255,0.1)';
                for (let y = 0; y < hoehe; y += 16) {
                    for (let x = ((y / 16) % 2) * 16; x < breite; x += 32) ctx.fillRect(x, y, 16, 16);
                }
            }
            ctx.save();
            ctx.translate(breite / 2, hoehe);
            ctx.rotate(Math.sin(winkel) * 0.04);
            ctx.translate(-breite / 2, -hoehe);
            const mitte = breite / 2;
            // Pullover, Hals, Kopf, Haare
            ctx.fillStyle = '#2f4f8f';
            ctx.beginPath();
            ctx.ellipse(mitte, hoehe * 1.256, breite * 0.284, hoehe * 0.644, 0, Math.PI, 0);
            ctx.fill();
            ctx.fillStyle = '#c8927a';
            ctx.fillRect(mitte - 27, hoehe * 0.544, 54, hoehe * 0.194);
            ctx.fillStyle = '#d7a184';
            ctx.beginPath();
            ctx.ellipse(mitte, hoehe * 0.394, 57, hoehe * 0.2, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#3a2a1e';
            ctx.beginPath();
            ctx.ellipse(mitte, hoehe * 0.294, 60, hoehe * 0.122, 0, Math.PI, 0);
            ctx.fill();
            ctx.fillRect(mitte - 60, hoehe * 0.294, 14, 50);
            ctx.fillRect(mitte + 46, hoehe * 0.294, 14, 50);
            // Augen und Mund
            ctx.fillStyle = 'rgba(60,40,30,0.75)';
            ctx.beginPath();
            ctx.ellipse(mitte - 22, hoehe * 0.383, 6, 4, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(mitte + 22, hoehe * 0.383, 6, 4, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(150,70,60,0.8)';
            ctx.beginPath();
            ctx.ellipse(mitte, hoehe * 0.494, 16, 6, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        };
        malen();
        setInterval(malen, 60);
        return canvas;
    };

    // Geteilter Bildschirm: eine Folie mit Balken, die sich füllen
    const folie = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext('2d');
        let schritt = 0;
        const teile = [0.62, 0.4, 0.85, 0.25];
        const malen = () => {
            schritt += 1;
            ctx.fillStyle = '#f8fafc';
            ctx.fillRect(0, 0, 1280, 720);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 64px sans-serif';
            ctx.fillText('Projektplan', 80, 130);
            ctx.fillStyle = '#475569';
            ctx.font = '32px sans-serif';
            ctx.fillText('Meilensteine im Überblick', 80, 190);
            teile.forEach((teil, i) => {
                const oben = 270 + i * 100;
                ctx.fillStyle = '#e2e8f0';
                ctx.fillRect(320, oben, 820, 44);
                ctx.fillStyle = i === 2 ? '#0ea5e9' : '#6366f1';
                ctx.fillRect(320, oben, 820 * Math.min(1, teil + 0.04 * Math.sin(schritt / 8 + i)), 44);
            });
            ctx.fillStyle = '#0f172a';
            ctx.font = '28px sans-serif';
            ctx.fillText('Folie ' + (1 + (Math.floor(schritt / 40) % 3)), 80, 680);
        };
        malen();
        setInterval(malen, 100);
        return canvas;
    };

    // Stumme Tonspur: eine Tonerzeugung, die dauernd 0 liefert
    let tonkontext = null;
    const tonspur = () => {
        tonkontext ??= new AudioContext();
        const ziel = tonkontext.createMediaStreamDestination();
        const stille = tonkontext.createConstantSource();
        stille.offset.value = 0;
        stille.connect(ziel);
        stille.start();
        return ziel.stream.getAudioTracks()[0];
    };

    // Mikrofon: ein Dauerton hinter einem Lautstärkeregler. e2e.mikrofonLaut macht ihn
    // hörbar (standardmäßig still). Der Ton geht nur in die Spur, die zum Meeting gesendet
    // wird, nie an die Lautsprecher des Rechners
    const lautstaerken = [];
    let mikrofonLaut = false;
    const mikrofon = () => {
        tonkontext ??= new AudioContext();
        const ziel = tonkontext.createMediaStreamDestination();
        const ton = tonkontext.createOscillator();
        ton.frequency.value = 440;
        const lautstaerke = tonkontext.createGain();
        lautstaerke.gain.value = mikrofonLaut ? 0.25 : 0;
        ton.connect(lautstaerke);
        lautstaerke.connect(ziel);
        ton.start();
        lautstaerken.push(lautstaerke);
        return ziel.stream.getAudioTracks()[0];
    };
    Object.defineProperty(e2e, 'mikrofonLaut', {
        get: () => mikrofonLaut,
        set: (wert) => {
            mikrofonLaut = wert === true;
            for (const knoten of lautstaerken) knoten.gain.value = mikrofonLaut ? 0.25 : 0;
        },
    });

    MediaDevices.prototype.getUserMedia = async function (constraints) {
        const verweigert = (art) => e2e.verweigern === true || e2e.verweigern === art;
        if ((constraints?.audio && verweigert('audio')) || (constraints?.video && verweigert('video'))) {
            throw new DOMException('Kunstgerät verweigert', 'NotAllowedError');
        }
        const stream = new MediaStream();
        if (constraints?.video) stream.addTrack(kamera().captureStream(20).getVideoTracks()[0]);
        if (constraints?.audio) stream.addTrack(mikrofon());
        e2e.abruf += 1;
        return merken(stream);
    };
    MediaDevices.prototype.getDisplayMedia = async function (constraints) {
        const stream = folie().captureStream(10);
        // Ton des Bildschirms: nur wenn die Seite ihn anfordert. So verhält sich auch ein
        // echter Browser, bei dem niemand das Häkchen für den Ton gesetzt hat
        if (constraints?.audio && e2e.bildschirmTon !== false) stream.addTrack(tonspur());
        e2e.anzeige = stream.getVideoTracks()[0];
        return merken(stream);
    };

    // Störquelle für die Verbindungsanzeige (e2e.netz): Die Seite liest Antwortzeit und
    // Paketverlust aus der Verbindungsstatistik des Browsers. Hier bekommt sie Statistiken,
    // die eine schlechte Leitung vortäuschen. Der Verlust zählt erst ab dem Einschalten
    // der Störung und wächst mit dem Senden bzw. Empfangen, damit er der gewünschten
    // Rate entspricht. (Die Seite liest über Sender, Empfänger oder die Verbindung selbst;
    // deshalb werden alle drei ersetzt)
    let letzteStoerung = null;
    const zaehlerBeiBeginn = new Map();
    const echteStatistik = (art) => {
        const original = art.prototype.getStats;
        if (typeof original !== 'function') return;
        art.prototype.getStats = async function (...args) {
            const report = await original.apply(this, args);
            const stoerung = e2e.netz;
            if (!stoerung) return report;
            const eintraege = [...report.values()];
            if (stoerung !== letzteStoerung) {
                letzteStoerung = stoerung;
                zaehlerBeiBeginn.clear();
            }
            // Seit Beginn der Störung gesendet bzw. empfangen, je Spur
            const laufend = new Map();
            for (const eintrag of eintraege) {
                if (eintrag.type !== 'outbound-rtp' && eintrag.type !== 'inbound-rtp') continue;
                const zaehler = eintrag.packetsSent ?? eintrag.packetsReceived ?? 0;
                if (!zaehlerBeiBeginn.has(eintrag.ssrc)) zaehlerBeiBeginn.set(eintrag.ssrc, zaehler);
                laufend.set(eintrag.ssrc, zaehler - zaehlerBeiBeginn.get(eintrag.ssrc));
            }
            const verloren = (ssrc) => Math.round(((laufend.get(ssrc) ?? 0) * stoerung.verlust) / 100);
            return new Map(eintraege.map((eintrag) => {
                if (eintrag.type === 'remote-inbound-rtp') {
                    return [eintrag.id, Object.assign({}, eintrag, { roundTripTime: stoerung.antwortzeit / 1000, packetsLost: Math.max(eintrag.packetsLost || 0, verloren(eintrag.ssrc)) })];
                }
                if (eintrag.type === 'inbound-rtp') {
                    return [eintrag.id, Object.assign({}, eintrag, { packetsLost: Math.max(eintrag.packetsLost || 0, verloren(eintrag.ssrc)) })];
                }
                if (eintrag.type === 'candidate-pair') {
                    return [eintrag.id, Object.assign({}, eintrag, { currentRoundTripTime: stoerung.antwortzeit / 1000 })];
                }
                return [eintrag.id, eintrag];
            }));
        };
    };
    for (const art of [globalThis.RTCPeerConnection, globalThis.RTCRtpSender, globalThis.RTCRtpReceiver]) {
        if (typeof art === 'function') echteStatistik(art);
    }
})();
`;

// Eine Verbindung zur Debug-Schnittstelle eines Tabs oder des Browsers
export class Connection {
    constructor(socket) {
        this.socket = socket;
        this.nextId = 0;
        this.pending = new Map();
        this.listeners = new Map();
        socket.onmessage = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id) {
                const waiting = this.pending.get(message.id);
                if (!waiting) return;
                this.pending.delete(message.id);
                if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
                else waiting.resolve(message.result);
                return;
            }
            for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
        };
        socket.onclose = () => {
            for (const waiting of this.pending.values()) waiting.reject(new Error('Verbindung zum Browser getrennt'));
            this.pending.clear();
        };
    }

    static async open(url) {
        const socket = new WebSocket(url);
        await new Promise((resolve, reject) => {
            // Auch hier eine Zeitgrenze: ohne Antwort dürfte das Warten nie enden
            const timer = setTimeout(() => reject(new Error(`Keine Verbindung zum Browser unter ${url} (Zeit überschritten)`)), 5000);
            socket.onopen = () => {
                clearTimeout(timer);
                resolve();
            };
            socket.onerror = () => {
                clearTimeout(timer);
                reject(new Error(`Keine Verbindung zum Browser unter ${url}`));
            };
        });
        return new Connection(socket);
    }

    // Schickt einen Befehl und wartet auf die Antwort. Kommt nach timeoutMs keine,
    // gilt der Befehl als gescheitert, statt den Test für immer warten zu lassen.
    send(method, params = {}, timeoutMs = 30_000) {
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`${method}: keine Antwort aus dem Browser nach ${timeoutMs} ms`));
            }, timeoutMs);
            const settle = (work) => (value) => {
                clearTimeout(timer);
                work(value);
            };
            this.pending.set(id, { resolve: settle(resolve), reject: settle(reject), method });
            this.socket.send(JSON.stringify({ id, method, params }));
        });
    }

    on(method, listener) {
        if (!this.listeners.has(method)) this.listeners.set(method, []);
        this.listeners.get(method).push(listener);
    }

    // Löst das Versprechen, sobald das Ereignis einmal eingetroffen ist
    once(method) {
        return new Promise((resolve) => this.on(method, resolve));
    }

    close() {
        this.socket.close();
    }
}

export class Page {
    constructor(browser, connection, targetId) {
        this.browser = browser;
        this.connection = connection;
        this.targetId = targetId;
        // Meldungen des Tabs: console-Fehler, nicht gefangene Ausnahmen, Einträge des Browsers
        this.errors = [];
        this.console = [];
        // Was eine Prüfung bewusst herbeiführt (etwa der Ausfall des Servers): gemessen,
        // aber am Ende nicht als unerklärlich gezählt
        this.ignored = [];
        // Rückfrage-Fenster (confirm, alert) automatisch bejahen
        this.autoAcceptDialogs = false;
        this.name = browser.name;
        connection.on('Page.javascriptDialogOpening', () => {
            if (this.autoAcceptDialogs) connection.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        });
        connection.on('Runtime.consoleAPICalled', (event) => {
            const text = event.args.map((arg) => arg.value ?? arg.description ?? '').join(' ');
            this.console.push({ type: event.type, text });
            if (event.type === 'error') this.errors.push({ kind: 'console', text, at: new Date().toISOString() });
        });
        connection.on('Runtime.exceptionThrown', (event) => {
            const details = event.exceptionDetails;
            this.errors.push({ kind: 'exception', text: details.exception?.description || details.text, at: new Date().toISOString() });
        });
        connection.on('Log.entryAdded', ({ entry }) => {
            if (entry.level !== 'error') return;
            // Antworten der Schnittstelle mit 4xx sind erwartet, wenn eine Prüfung eine
            // falsche Zahl oder ein volles Meeting versucht. Alles andere zählt: blockierte
            // Inhalte, nicht geladene Dateien, Abstürze des Servers (5xx)
            const status = entry.networkInfo?.statusCode ?? Number(/status of (\d{3})/.exec(entry.text)?.[1] ?? 0);
            if (entry.source === 'network' && /\/api\//.test(entry.url ?? '') && status >= 400 && status < 500) return;
            this.errors.push({ kind: entry.source, text: `${entry.text} ${entry.url || ''}`.trim(), at: new Date().toISOString() });
        });
    }

    // init: Programm, das in jedem Tab noch vor dem Seitenprogramm läuft (etwa eine
    // feste Uhr für die Anleitungsbilder). locale und timezoneId: Sprache und
    // Zeitzonenzone des Tabs, wie sie das Datum-Eingabefeld und die Ortszeit nutzen.
    static async open(browser, url, { phone = false, width, height, scale, init, locale, timezoneId } = {}) {
        const response = await fetch(`http://127.0.0.1:${browser.port}/json/new?about:blank`, { method: 'PUT' });
        if (!response.ok) throw new Error(`Tab konnte nicht angelegt werden (HTTP ${response.status})`);
        const target = await response.json();
        const connection = await Connection.open(target.webSocketDebuggerUrl);
        const page = new Page(browser, connection, target.id);

        await connection.send('Page.enable');
        await connection.send('Runtime.enable');
        await connection.send('Log.enable');
        // Das Kunstgerät muss stehen, bevor das Seitenprogramm läuft
        await connection.send('Page.addScriptToEvaluateOnNewDocument', { source: SYNTHETIC_MEDIA.replaceAll('__MEET_STUFE__', HINTERGRUND_STUFE) });
        if (init) await connection.send('Page.addScriptToEvaluateOnNewDocument', { source: init });
        // Sprache und Gerät in einem Aufruf: Ein zweiter überschreibt den ersten, und ohne
        // die Browser-Kennung lehnt Chrome den Aufruf ab
        const identity = {};
        if (locale) {
            await connection.send('Emulation.setLocaleOverride', { locale });
            identity.acceptLanguage = `${locale},${locale.split('-')[0]}`;
        }
        if (phone) {
            identity.userAgent = IPHONE_UA;
            identity.platform = 'iPhone';
            await connection.send('Emulation.setTouchEmulationEnabled', { enabled: true });
        }
        if (Object.keys(identity).length) {
            identity.userAgent ??= await page.evaluate('navigator.userAgent');
            await connection.send('Emulation.setUserAgentOverride', identity);
        }
        if (timezoneId) await connection.send('Emulation.setTimezoneOverride', { timezoneId });
        await page.setViewport(width ?? (phone ? 390 : 1280), height ?? (phone ? 844 : 820), { phone, scale });
        if (url) await page.goto(url);
        return page;
    }

    // Wertet im Tab aus. Liefert den Wert; wartet auf Versprechen.
    async evaluate(expression) {
        const { result, exceptionDetails } = await this.connection.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (exceptionDetails) {
            throw new Error(exceptionDetails.exception?.description || exceptionDetails.text || 'Fehler im Tab');
        }
        return result.value;
    }

    // Wartet, bis der Ausdruck im Tab etwas Wahres liefert
    async waitFor(expression, { timeout = 20_000, interval = 100, label = expression } = {}) {
        const deadline = Date.now() + timeout;
        let lastError = null;
        while (Date.now() < deadline) {
            try {
                const value = await this.evaluate(expression);
                if (value) return value;
                lastError = null;
            } catch (error) {
                // Etwa während einer Navigation: gleich noch einmal
                lastError = error;
            }
            await sleep(interval);
        }
        throw new Error(`Zeitüberschreitung (${timeout} ms): ${label}${lastError ? ` – zuletzt: ${lastError.message}` : ''}`);
    }

    // Öffnet eine Adresse und wartet, bis sie geladen ist. (readyState allein reicht
    // nicht: es könnte noch die bisherige Seite melden.)
    async goto(url) {
        const loaded = this.connection.once('Page.loadEventFired');
        const { errorText } = await this.connection.send('Page.navigate', { url });
        if (errorText) throw new Error(`Seite ${url} nicht ladbar: ${errorText}`);
        await Promise.race([loaded, sleep(20_000)]);
    }

    // Maße des Fensters. handy: wie ein Smartphone (eigener Maßstab für die Seite,
    // Berührung statt Maus, iPhone-Kennung)
    async setViewport(width, height, { phone = false, scale } = {}) {
        await this.connection.send('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: scale ?? (phone ? 2 : 1),
            mobile: phone,
        });
        if (!phone) {
            await this.connection.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        }
        // Lay-out neu rechnen lassen, bevor gemessen wird
        await sleep(250);
    }

    // Klick mit der Maus auf die Mitte des Elements. Scheitert, wenn es fehlt,
    // unsichtbar, abgeschaltet oder von etwas anderem verdeckt ist. clickCount: 2 meldet
    // den Klick als zweiten eines Doppelklicks
    async click(selector, { clickCount = 1 } = {}) {
        const point = await this.evaluate(`(() => {
            const element = document.querySelector(${JSON.stringify(selector)});
            if (!element) return { problem: 'nicht gefunden' };
            if (element.disabled) return { problem: 'abgeschaltet' };
            const rect = element.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return { problem: 'unsichtbar (keine Fläche)' };
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const hit = document.elementFromPoint(x, y);
            return { x, y, problem: hit === element || element.contains(hit) ? null : 'verdeckt' };
        })()`);
        if (point.problem) throw new Error(`Klick auf ${selector} nicht möglich: ${point.problem}`);
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
            await this.connection.send('Input.dispatchMouseEvent', {
                type,
                x: point.x,
                y: point.y,
                button: 'left',
                clickCount,
            });
        }
    }

    // Doppelklick auf die Mitte des Elements
    async dblclick(selector) {
        await this.click(selector);
        await this.click(selector, { clickCount: 2 });
    }

    // Tippt in ein Feld und ersetzt dessen Inhalt
    async type(selector, text) {
        await this.click(selector);
        await this.evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
        await this.connection.send('Input.insertText', { text });
    }

    // Eine Taste ('Enter', 'Escape') oder eine Kombination ('Control+d', 'Control+Shift+b',
    // '?'): Zusatztasten vor dem letzten Plus, genannt Control, Shift, Alt und Meta
    async press(keys) {
        const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
        const NAMED = { Enter: ['Enter', 13], Escape: ['Escape', 27], Tab: ['Tab', 9] };
        const parts = keys.split('+');
        const last = parts.pop();
        // ? ist Umschalt und /
        const modifiers = parts.reduce((bits, name) => bits | (MODIFIERS[name] || 0), 0) | (last === '?' ? MODIFIERS.Shift : 0);
        const letter = /^[a-z]$/i.exec(last);
        const virtual = letter ? last.toUpperCase().charCodeAt(0) : NAMED[last]?.[1] ?? 191;
        const base = {
            key: letter ? (modifiers & MODIFIERS.Shift ? last.toUpperCase() : last) : last,
            code: letter ? `Key${last.toUpperCase()}` : NAMED[last]?.[0] ?? 'Slash',
            windowsVirtualKeyCode: virtual,
            nativeVirtualKeyCode: virtual,
            modifiers,
        };
        // Das Zeichen, das die Taste schreibt: nur ohne Strg, Alt und Meta. Enter meldet \r
        const plain = !(modifiers & (MODIFIERS.Alt | MODIFIERS.Control | MODIFIERS.Meta));
        const text = last === 'Enter' ? '\r' : plain && !NAMED[last] ? last : undefined;
        await this.connection.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(text === undefined ? {} : { text }) });
        await this.connection.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    }

    // Bildschirmfoto als PNG-Datei
    async screenshot(file) {
        const { data } = await this.connection.send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
    }

    // Legt dem Dateiauswahlfeld eine Datei unter, wie vom Dialog gewählt
    async setFile(selector, file) {
        const { root } = await this.connection.send('DOM.getDocument', { depth: 0 });
        const { nodeId } = await this.connection.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        await this.connection.send('DOM.setFileInputFiles', { files: [file], nodeId });
    }

    // Drosselt das Netz des Tabs. latency in Millisekunden, download/upload in Byte/s
    async setNetwork({ latency = 0, download = -1, upload = -1, offline = false } = {}) {
        await this.connection.send('Network.enable');
        await this.connection.send('Network.emulateNetworkConditions', {
            offline,
            latency,
            downloadThroughput: download,
            uploadThroughput: upload,
        });
    }

    // Meldungen, die eine Prüfung an diesem Tab bewusst herbeiführt
    ignoreErrors(pattern) {
        this.ignored.push(pattern);
    }

    // Alle Meldungen, die auf einen Fehler hindeuten, außer bekannten harmlosen und den
    // an diesem Tab erwarteten
    unexpectedErrors({ ignore = [] } = {}) {
        return this.errors.filter((error) => ![...ignore, ...this.ignored].some((pattern) => pattern.test(error.text)));
    }

    async close() {
        this.connection.close();
        // Mit Zeitgrenze: sonst hängt der Test für immer, sollte Chrome nicht antworten
        await fetch(`http://127.0.0.1:${this.browser.port}/json/close/${this.targetId}`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
}

export class Browser {
    constructor(child, profileDir, port, name) {
        this.child = child;
        this.profileDir = profileDir;
        this.port = port;
        this.name = name;
    }

    static async start(port, name = `Browser ${port}`) {
        const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), `${PROFILE_MARKER}-`));
        const args = [
            '--headless=new',
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${profileDir}`,
            // Ton darf ohne Klick abgespielt werden, wie bei einem Meeting
            '--autoplay-policy=no-user-gesture-required',
            // ...aber nicht an die Lautsprecher des Rechners: der Test muss stumm bleiben
            '--mute-audio',
            // Ein unsichtbares Fenster gilt sonst als verdeckt: Videos und Timer würden gedrosselt
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
            '--disable-features=CalculateNativeWinOcclusion',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-extensions',
            ...(STARKE_KARTE ? ['--force_high_performance_gpu'] : []),
            'about:blank',
        ];
        const child = spawn(CHROME, args, { stdio: 'ignore', windowsHide: true });
        const browser = new Browser(child, profileDir, port, name);
        instances.add(browser);

        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
            if (child.exitCode !== null) throw new Error(`Chrome endete sofort mit Code ${child.exitCode}. Ist es unter ${CHROME} installiert?`);
            const ready = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) }).then((response) => response.ok, () => false);
            if (ready) return browser;
            await sleep(200);
        }
        await browser.close();
        throw new Error(`Chrome antwortet nicht auf Port ${port}.`);
    }

    open(url, options) {
        return Page.open(this, url, options);
    }

    // Beendet genau diese Instanz: erst höflich, sonst über ihre Prozessnummer
    async close() {
        try {
            const version = await fetch(`http://127.0.0.1:${this.port}/json/version`, { signal: AbortSignal.timeout(5000) })
                .then((response) => response.json())
                .catch(() => null);
            if (version) {
                const connection = await Connection.open(version.webSocketDebuggerUrl);
                await Promise.race([connection.send('Browser.close').catch(() => {}), sleep(2000)]);
                connection.close();
            }
        } catch {
            // schon weg
        }
        const deadline = Date.now() + 3000;
        while (this.child.exitCode === null && Date.now() < deadline) await sleep(100);
        if (this.child.exitCode === null) killTree(this.child.pid);
        await sleep(300);
        // Die Profildateien sind erst nach dem Ende frei; unter Windows mit etwas Geduld.
        // Gelingt es nicht, entfernt der nächste Lauf den Ordner (removeProfiles)
        for (let attempt = 0; attempt < 20; attempt += 1) {
            try {
                fs.rmSync(this.profileDir, { recursive: true, force: true });
                break;
            } catch {
                await sleep(300);
            }
        }
    }
}

function killTree(pid) {
    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
        try {
            process.kill(pid, 'SIGKILL');
        } catch {
            // schon beendet
        }
    }
}

// Ende aller Browser-Prozesse mit diesen Prozessnummern, samt ihrer Kindprozesse. Alle
// zugleich: nacheinander dauert bei vielen Prozessen über eine Minute
export async function endBrowsers(pids) {
    if (process.platform !== 'win32') {
        for (const pid of pids) killTree(pid);
        return;
    }
    await Promise.all(
        pids.map(
            (pid) =>
                new Promise((resolve) => {
                    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve());
                }),
        ),
    );
}

// Alle in diesem Prozess gestarteten Instanzen, damit am Ende des Laufs keiner übrig bleibt
const instances = new Set();

// Endet der Test abrupt, beendet Node alle Instanzen mit; ihre Kindprozesse gehen damit
// ebenfalls, und der nächste Lauf entfernt die Profilordner
process.on('exit', () => {
    for (const browser of instances) {
        if (browser.child.exitCode === null) browser.child.kill();
    }
});

// Beendet die in diesem Prozess gestarteten Instanzen, die noch laufen. Am Ende eines
// Laufs aufgerufen, nachdem alle ordentlich geschlossen wurden: ist hier noch einer da,
// hing er beim Schließen. Liefert deren Zahl.
export async function endStartedBrowsers() {
    const running = [...instances].filter((browser) => browser.child.exitCode === null);
    for (const browser of running) killTree(browser.child.pid);
    if (!running.length) return 0;
    await sleep(800);
    for (const browser of running) {
        try {
            fs.rmSync(browser.profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
            // noch in Gebrauch; der nächste Lauf entfernt den Ordner
        }
    }
    return running.length;
}

// Prozessnummern aller Browser mit unserem Profilmerkmal (etwa von einem abgebrochenen
// Lauf). Derzeit nur für Windows umgesetzt; der Befehl braucht dort 1 bis 4 Sekunden.
export function leftoverBrowsers() {
    if (process.platform !== 'win32') return [];
    const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*${PROFILE_MARKER}*' } | ForEach-Object { $_.ProcessId }`;
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
    return result.stdout
        .split(/\s+/)
        .filter(Boolean)
        .map(Number)
        .filter(Number.isInteger);
}

// Die Profilordner der Test-Browser im Zwischenlager. Ein ordentlich beendeter Lauf
// hinterlässt keinen; vorhanden sind nur Reste.
export function profileDirs() {
    try {
        return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`${PROFILE_MARKER}-`));
    } catch {
        return [];
    }
}

// Entfernt die Profilordner der Test-Browser aus diesem und früheren Läufen. Nur aufrufen,
// wenn kein Test-Browser mehr läuft, sonst sind die Dateien in Gebrauch. Liefert die Zahl
// der Ordner, die nicht weggingen.
export function removeProfiles() {
    let stuck = 0;
    for (const name of profileDirs()) {
        try {
            fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
            stuck += 1;
        }
    }
    return stuck;
}

export { sleep };
