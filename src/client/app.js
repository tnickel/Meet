import { DisconnectReason, Room, RoomEvent, Track } from 'livekit-client';
import { request } from './api.js';
import { $, formatClock, formatDateTime, formatRemaining, icon, readStoredName, storeName } from './ui.js';
import { createConnectionMonitor, readMediaStats } from './connection.js';
import { TILE_RATIO, fitStrip, fitTiles } from './tiles.js';
import { createCopier } from './copy.js';
import { HELP, SHORTCUTS, keyLabel, matchShortcut } from './shortcuts.js';
import { createLevelMeter, decibels, meterShare } from './level.js';
import {
    CHAT_HISTORY_TOPIC,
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
} from './chat.js';
import { chatErrorMessage, connectErrorMessage, joinErrorMessage, meetingStatusText } from './messages.js';
import { AUTO_REJOIN_DELAY_MS, planAfterDisconnect } from './rejoin.js';
import { deviceOptions } from './devices.js';
import {
    AUSFALL_EVENT,
    BLUR,
    CATALOG_URL,
    DEFAULT_STAGE,
    ERHOLT_EVENT,
    OFF,
    OWN_IMAGE_ID,
    STAGES,
    TUNING,
    createBackgroundManager,
    isBackgroundSupported,
    parseCatalog,
} from './background.js';

// So lange vor dem Ende wird die Restzeit hervorgehoben
const URGENT_MS = 5 * 60_000;
// Abstand der Messungen der Verbindungsqualität
const CONNECTION_INTERVAL_MS = 2000;
// Flaches Fenster quer (Handy quer): geteiltes Bild links, kleine Kamerabilder rechts.
// Derselbe Fall wie in style.css; die Breite der kleinen Bilder in rem
const FLAT_LANDSCAPE = '(min-width: 561px) and (max-height: 540px)';
const PREVIEW_REM = 8;
// Schmalere Kacheln (viele Personen am Handy) bekommen ein kleineres Namensschild
// (.kacheln-klein in style.css)
const SMALL_TILE_PX = 120;

// Setzt die Icons in den Schaltflächen, die im HTML stehen
for (const element of document.querySelectorAll('[data-icon]')) {
    element.innerHTML = icon(element.dataset.icon);
}

// ─── Einstiegsseite ─────────────────────────────────────────────────────────

const joinView = $('#join-view');
const joinForm = $('#join-form');
const nameInput = $('#name-input');
const codeInput = $('#code-input');
const joinMessage = $('#join-message');
const joinButton = $('#join-button');

// /123456 öffnet die Seite direkt mit ausgefüllter Meeting-Zahl. Wer schon tippte, bevor
// das Programm startete (langsame Leitung), behält das Getippte: Die Zahl aus der Adresse
// gewichtet dabei am meisten
// Eine vollständige Meeting-Zahl: 6 Stellen, bei permanenten Meetings 8
const isCode = (code) => /^(?:\d{6}|\d{8})$/.test(code);
const codeFromPath = location.pathname.match(/^\/(\d{6}|\d{8})\/?$/);
codeInput.value = codeFromPath ? codeFromPath[1] : codeInput.value.replace(/\D/g, '').slice(0, 8);
if (!nameInput.value) nameInput.value = readStoredName();
// Mehr als 6 Stellen brauchen am Handy engere Schrift (style.css)
const syncCodeWidth = () => codeInput.classList.toggle('code-long', codeInput.value.length > 6);
syncCodeWidth();
(codeInput.value ? nameInput : codeInput).focus();

codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 8);
    syncCodeWidth();
    scheduleMeetingStatus();
});

// ─── Zustand des Meetings ───────────────────────────────────────────────────
// Neben dem Feld mit der Zahl steht ein Punkt: grün, das Meeting ist offen; rot, es beginnt
// erst später (mit Uhrzeit); grau, es ist beendet oder zur Zahl gibt es kein Meeting. Der
// Zustand kommt vom Server (/api/meetings/<Zahl>), neu geholt, wenn sich die Zahl ändert,
// und in festem Abstand, solange die Einstiegsseite offen ist: So wechselt der Punkt von
// selbst auf grün, sobald das Meeting beginnt
const meetingStatus = $('#meeting-status');
const meetingStatusLabel = $('#meeting-status-text');
const STATUS_INTERVAL_MS = 15_000;
const STATUS_DEBOUNCE_MS = 300;
// Bei 6 Stellen kommen vielleicht noch zwei (permanentes Meeting). Wer beim Tippen kurz
// stockt, soll dafür keine falsche Zahl angerechnet bekommen: Der Server sperrt nach wenigen
const STATUS_DEBOUNCE_SHORT_MS = 1200;
let statusDebounce = null;
// Zählt die Anfragen: Antwortet eine ältere erst nach einer neueren, wird sie verworfen
let statusRequests = 0;
// Die Zahl, zu der die Zeile gerade etwas sagt
let statusShownFor = null;
// Die Zahl, deren Vorabchat gerade zu sehen ist
let preChatCode = null;
// Die Kennungen der gezeigten Nachrichten: Nur wenn sich etwas ändert, baut sich die Liste
// neu auf und springt ans Ende
let preChatShown = null;

function showMeetingStatus(meeting, code) {
    meetingStatus.hidden = !meeting;
    statusShownFor = meeting ? code : null;
    showPreChat(meeting?.permanent && meeting.status === 'active' ? code : null);
    if (!meeting) return;
    meetingStatus.dataset.state = meeting.status;
    meetingStatusLabel.textContent = meetingStatusText(meeting);
}

async function refreshMeetingStatus() {
    const code = codeInput.value;
    if (!isCode(code)) {
        // Eine noch laufende Antwort zur kürzeren Zahl davor zählt nicht mehr
        statusRequests += 1;
        return showMeetingStatus(null);
    }
    const own = ++statusRequests;
    const response = await request('GET', `/api/meetings/${code}`);
    if (own !== statusRequests) return;
    // Kommt keine Antwort (der Server ist weg, oder der Server bremst die Adresse aus),
    // bleibt der zuletzt bekannte Zustand stehen – aber nur, wenn er zu dieser Zahl gehört.
    // Von einer anderen weiß die Seite nichts: Dort verschwindet die Zeile, sonst stünde
    // der Zustand der vorigen Zahl neben der neuen
    if (response.status === 404) showMeetingStatus({ status: 'unknown' }, code);
    else if (response.ok) showMeetingStatus(response.data.meeting, code);
    else if (statusShownFor !== code) showMeetingStatus(null);
}

// Nach der letzten Änderung an der Zahl, nicht nach jedem Tastendruck
function scheduleMeetingStatus() {
    clearTimeout(statusDebounce);
    statusDebounce = setTimeout(refreshMeetingStatus, codeInput.value.length === 6 ? STATUS_DEBOUNCE_SHORT_MS : STATUS_DEBOUNCE_MS);
}

refreshMeetingStatus();
setInterval(() => {
    if (!document.hidden && !joinView.hidden) refreshMeetingStatus();
}, STATUS_INTERVAL_MS);

// ─── Vorabchat ──────────────────────────────────────────────────────────────
// Ein permanentes Meeting hat einen Chat, der auf dem Server liegt. Er steht schon auf der
// Einstiegsseite: So lassen sich Nachrichten hinterlassen, ohne dass jemand im Meeting ist.
// Im Meeting ist es derselbe Chat (syncChatHistory). Neues holt die Seite zusammen mit dem
// Zustand des Meetings

function showPreChat(code) {
    $('#pre-chat').hidden = !code;
    if (code !== preChatCode) {
        preChatCode = code;
        preChatShown = null;
        $('#pre-chat-messages').replaceChildren();
        $('#pre-chat-empty').hidden = true;
        showPreChatError(null);
    }
    if (code) loadPreChat(code);
}

async function loadPreChat(code) {
    const response = await request('GET', `/api/meetings/${code}/chat`);
    if (response.ok && code === preChatCode) renderPreChat(readStoredChat(response.data));
}

function renderPreChat(messages) {
    $('#pre-chat-empty').hidden = messages.length > 0;
    const shown = messages.map(({ id }) => id).join();
    if (shown === preChatShown) return;
    preChatShown = shown;
    const list = $('#pre-chat-messages');
    list.replaceChildren();
    for (const message of messages) appendChatMessage(message, isOwnMessage(message), list);
}

function showPreChatError(text) {
    $('#pre-chat-message').textContent = text || '';
    $('#pre-chat-message').hidden = !text;
}

$('#pre-chat-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#pre-chat-input');
    const button = $('#pre-chat-send');
    const code = preChatCode;
    const text = cleanChatText(input.value);
    if (!code || !text || button.disabled) return;
    const name = nameInput.value.trim();
    if (!name) {
        showPreChatError('Bitte oben zuerst deinen Namen eingeben.');
        return nameInput.focus();
    }

    button.disabled = true;
    showPreChatError(null);
    const response = await storeChatMessage(code, { id: newChatId(), name, text });
    button.disabled = false;
    // Inzwischen steht eine andere Zahl im Feld: Die Antwort gehört nicht mehr hierher
    if (code !== preChatCode) return;
    if (!response.ok) return showPreChatError(chatErrorMessage(response));
    storeName(name);
    input.value = '';
    renderPreChat(readStoredChat(response.data));
});

// Nachrichten, deren Ablegen auf dem Server noch läuft: Kennung → Anfrage
const storing = new Map();

// Legt eine Nachricht im Chat auf dem Server ab
function storeChatMessage(code, { id, name, text }) {
    const running = request('POST', `/api/meetings/${code}/chat`, { id, name, text, key: chatKey }).finally(() => storing.delete(id));
    storing.set(id, running);
    return running;
}

// Entfernt eine eigene Nachricht, bei allen: das x im Chat und im Vorabchat
async function removeOwnMessage(id) {
    const inRoom = Boolean(room);
    const code = inRoom ? meeting.code : preChatCode;
    // Gerade erst geschrieben: Der Server muss sie erst haben
    await storing.get(id);
    const response = await request('DELETE', `/api/meetings/${code}/chat/${encodeURIComponent(id)}`, { key: chatKey });
    if (inRoom) {
        if (!room || meeting.code !== code) return;
        if (response.ok) dropChatMessage(id);
        else showNotice('Die Nachricht konnte nicht entfernt werden.');
    } else if (code === preChatCode) {
        showPreChatError(response.ok ? null : 'Die Nachricht konnte nicht entfernt werden.');
        if (response.ok) renderPreChat(readStoredChat(response.data));
        else loadPreChat(code);
    }
}

joinForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    const code = codeInput.value;
    if (!isCode(code) || !name) {
        return showJoinError('Bitte Namen und die 6- oder 8-stellige Meeting-Zahl eingeben.');
    }

    joinButton.disabled = true;
    showJoinError(null);
    const response = await request('POST', '/api/join', { code, name });
    joinButton.disabled = false;

    if (!response.ok) {
        // Der Punkt soll zum Hinweis passen (etwa: das Meeting ist inzwischen beendet)
        refreshMeetingStatus();
        return showJoinError(joinErrorMessage(response));
    }
    storeName(name);
    const { meeting: details, token, url } = response.data;
    await enterRoom({ name, token, url, code: details.code, endsAt: details.endsAt, maxParticipants: details.maxParticipants });
});

function showJoinError(message) {
    joinMessage.textContent = message || '';
    joinMessage.hidden = !message;
}

// ─── Meeting-Raum ───────────────────────────────────────────────────────────

const roomView = $('#room-view');
// Die Meeting-Zahl in der Kopfzeile ist eine Schaltfläche (Einladungslink kopieren)
const roomCode = $('#room-code');
const roomCodeValue = $('#room-code-value');
// Die Leiste „noch allein im Raum" samt ihrer Schaltfläche
const aloneHint = $('#alone-hint');
const roomTime = $('#room-time');
const roomPeople = $('#room-people');
const connectionEl = $('#room-connection');
const connectionValue = $('#room-connection-value');
const tilesEl = $('#tiles');
const tileStrip = $('.tile-strip');
const bannerEl = $('#banner');
const overlayEl = $('#overlay');
const chatEl = $('#chat');
const chatMessages = $('#chat-messages');
const chatInput = $('#chat-input');
const chatBadge = $('#chat-badge');
// Für Vorlesegeräte: meldet Nachrichten, während der Chat geschlossen ist
const chatHint = $('#chat-hinweis');
const settingsDialog = $('#settings-dialog');
const speakerField = $('#speaker-field');
const leaveDialog = $('#leave-dialog');
const keysDialog = $('#keys-dialog');
const DEVICE_FIELDS = [
    ['audioinput', $('#mic-select')],
    ['videoinput', $('#camera-select')],
    ['audiooutput', $('#speaker-select')],
];

// Zustand des laufenden Meetings
let room = null;
let meeting = null;
let maxParticipants = 0;
let leaving = false;
let clockTimer = null;
// Nachrichten, die eingetroffen sind, während der Chat geschlossen war
const unread = createUnread();
// Der Chat dieses Meetings. Wer dazu- oder zurückkommt, bekommt ihn von den anderen
const chatLog = createChatLog();
// Hat schon jemand auf die Frage nach dem Verlauf geantwortet?
let historyAnswered = false;
// So oft und in diesem Abstand fragt die Seite danach, bis jemand antwortet
const HISTORY_ATTEMPTS = 4;
const HISTORY_RETRY_MS = 2000;
// Nach einem Abriss bleibt der eigene Verlauf so lange gültig. War das Gerät länger weg
// (etwa im Ruhezustand), zählt nur noch, was die anderen im Meeting haben: Sonst brächte
// es einen alten Chat zurück, obwohl inzwischen alle gegangen waren
const CHAT_KEEP_MS = 10 * 60_000;
// Wann die Verbindung zuletzt stand
let chatSeenAt = 0;
// Bisherige automatische Versuche, nach einem Abriss erneut beizutreten
let autoRejoins = 0;
let connectionTimer = null;
// Der Raum, dessen Verbindungsaufbau gerade läuft (siehe enterRoom und teardown)
let connecting = null;
// Räume, die schon getrennt wurden: abandon darf sie nur einmal anfassen
const discarded = new WeakSet();
// Wie lange ein nicht mehr gewollter Verbindungsaufbau höchstens auslaufen darf, bevor
// er doch abgerissen wird
const CANCEL_GRACE_MS = 20_000;
// So lange darf der Hintergrund vor der Kamera laden, bevor ein Hinweis es erklärt
const CAMERA_WAIT_MS = 700;
// Paketzähler der letzten Messung, für den Verlust im Zeitraum dazwischen
let lastStats = null;
// Schlüssel (Identität bzw. Identität:screen) → Kachel
const tiles = new Map();

const local = () => room?.localParticipant;
const isOn = (source) => {
    const publication = local()?.getTrackPublication(source);
    return Boolean(publication && !publication.isMuted);
};

// Verbindet sich mit dem Meeting und schaltet Kamera und Mikrofon frei. Liefert
// false, wenn der Verbindungsaufbau scheitert; dann entscheidet onConnectError,
// was zu sehen ist.
async function enterRoom(session, onConnectError = handleConnectError) {
    meeting = { code: session.code, endsAt: session.endsAt, name: session.name };
    maxParticipants = session.maxParticipants;
    leaving = false;
    room = new Room({ adaptiveStream: true, dynacast: true });
    bindRoomEvents(room);

    joinView.hidden = true;
    roomView.hidden = false;
    document.title = `Meeting ${meeting.code}`;
    roomCodeValue.textContent = meeting.code;
    roomCode.classList.toggle('code-long', meeting.code.length > 6);
    roomCode.title = 'Einladungslink kopieren';
    updateClock();
    showOverlay({
        title: 'Verbindung wird hergestellt…',
        busy: true,
        actions: [{ label: 'Abbrechen', onClick: resetToJoin }],
    });

    const current = room;
    connecting = current;
    let failure = null;
    try {
        await current.connect(session.url, session.token);
    } catch (error) {
        failure = error;
    }
    if (connecting === current) connecting = null;
    // Während des Verbindungsaufbaus abgebrochen oder ein anderer Raum gestartet:
    // Dieser Raum darf nicht als stummer Teilnehmer drin bleiben und einen Platz belegen
    if (room !== current) return abandon(current);
    if (failure) {
        await onConnectError(failure);
        return false;
    }

    // Der Raum weiß sein Ende, etwa eines, das die Verwaltung inzwischen geändert hat
    applyRoomEnd(current.metadata);
    autoRejoins = 0;
    hideOverlay();
    clearInterval(clockTimer);
    clockTimer = setInterval(updateClock, 15_000);
    updateClock();
    lastStats = null;
    connection.reset();
    chatSeenAt = Date.now();
    clearInterval(connectionTimer);
    sampleConnection();
    connectionTimer = setInterval(sampleConnection, CONNECTION_INTERVAL_MS);

    addTile(room.localParticipant);
    for (const participant of room.remoteParticipants.values()) addTile(participant);
    syncPeople();

    // Nicht darauf warten: Kamera und Mikrofon sollen sofort angehen
    syncChatHistory(current);
    await publishDevices();
    fillDeviceSelects();
    // Ein beim letzten Mal gewählter Hintergrund gilt auch hier wieder
    hintergrund.apply();
    return true;
}

// Löst einen Raum auf, den niemand mehr braucht. Liefert immer false. Jeder Raum wird
// nur einmal getrennt, egal ob enterRoom oder die Notbremse in teardown ihn melden.
function abandon(unwanted) {
    if (discarded.has(unwanted)) return false;
    discarded.add(unwanted);
    unwanted.disconnect().catch(() => {});
    try {
        // ältere SDK-Versionen kennen dispose nicht
        unwanted.dispose?.()?.catch(() => {});
    } catch {
        // schon getrennt
    }
    return false;
}

// Übersetzt einen fehlgeschlagenen Verbindungsaufbau für die Einstiegsseite
async function handleConnectError(error) {
    await resetToJoin();
    showJoinError(connectErrorMessage(error));
}

// Bittet um Kamera und Mikrofon. Verweigert der Browser den Zugriff, bleibt das
// Meeting trotzdem nutzbar (z. B. nur zuhören).
async function publishDevices() {
    const current = room;
    if (!current) return;
    const denied = [];
    try {
        await enableMicrophone(current);
    } catch {
        denied.push('Mikrofon');
    }
    // Während der Freigabe wurde der Raum verlassen: nichts mehr anzeigen
    if (room !== current) return;
    try {
        await enableCamera(current);
    } catch {
        denied.push('Kamera');
    }
    if (room !== current) return;
    syncControls();

    // Der Hinweis eines früheren Versuchs verschwindet, wenn jetzt alles ging. Ein
    // anderer Hinweis, der inzwischen dazwischenkam (etwa „Verbindung unterbrochen"),
    // bleibt: showBanner merkt sich, wozu er gehört
    if (denied.length) {
        showBanner(`Folgende Geräte konnten nicht aktiviert werden: ${denied.join(', ')}. Bitte die Freigabe im Browser prüfen.`, {
            label: 'Erneut versuchen',
            onClick: publishDevices,
        }, BANNER_DEVICES);
    } else {
        hideBanner(BANNER_DEVICES);
    }
}

// Das laufende Einschalten der Kamera: { room, track, skip, done }. track: die Kamera, deren Bild
// noch nicht hinausgeht, weil ihr Hintergrund erst lädt; skip: nicht länger darauf warten
let cameraStart = null;

// Schaltet die Kamera ein. Ein zweiter Aufruf währenddessen (etwa ein Klick auf „Kamera")
// wartet auf denselben Vorgang
function enableCamera(current) {
    if (cameraStart?.room === current) return cameraStart.done;
    const start = { room: current, track: null, skip: null };
    cameraStart = start;
    start.done = startCamera(start).finally(() => {
        if (cameraStart === start) cameraStart = null;
    });
    return start.done;
}

// Ist ein Hintergrund gewählt, geht das Bild erst hinaus, wenn er läuft: Sonst sähen die anderen
// so lange den echten Raum. Lässt er sich nicht einrichten, bleibt die Kamera aus. Nur wenn die
// Grafikkarte für den Standardfilter nicht reicht, geht es ohne Hintergrund weiter, mit Hinweis
async function startCamera(start) {
    const me = start.room.localParticipant;
    if (hintergrund.choice.typ === 'aus') return me.setCameraEnabled(true);

    const waiting = setTimeout(() => {
        if (room !== start.room) return;
        showBanner('Dein Hintergrund wird geladen, danach geht deine Kamera an. Beim ersten Mal kann das etwas dauern.', start.track && { label: 'Kamera ohne Hintergrund', onClick: () => chooseHintergrund(OFF) }, BANNER_CAMERA);
    }, CAMERA_WAIT_MS);
    try {
        const publication = me.getTrackPublication(Track.Source.Camera);
        if (publication?.track) {
            // Nur ausgeschaltet: Die Erkennung hängt noch an der Kamera und beginnt mit ihr neu,
            // bevor ein Bild hinausgeht
            if (publication.track.getProcessor()) {
                try {
                    return await publication.unmute();
                } catch (error) {
                    // Den Zugriff auf die Kamera verweigert der Browser mit einer DOMException
                    if (error instanceof DOMException) throw error;
                    console.error('Hintergrund:', error);
                }
            }
            // Der Hintergrund kam erst bei ausgeschalteter Kamera dazu: mit einer neuen beginnen
            await me.unpublishTrack(publication.track);
        }
        const [track] = await me.createTracks({ video: true });
        if (room !== start.room) return track.stop();
        start.track = track;
        const skipped = new Promise((resolve) => {
            start.skip = () => resolve(true);
        });
        const ready = await Promise.race([hintergrund.apply(track), skipped]);
        // Währenddessen wurde der Raum verlassen: das Gerät gleich wieder freigeben
        if (room !== start.room) return track.stop();
        if (!ready && !hintergrund.tooWeak) {
            track.stop();
            showBanner('Dein Hintergrund lässt sich nicht einrichten. Deine Kamera bleibt aus, damit niemand deinen Raum sieht.', {
                label: 'Kamera ohne Hintergrund',
                onClick: async () => {
                    await chooseHintergrund(OFF);
                    publishDevices();
                },
            }, BANNER_HINTERGRUND);
            return;
        }
        try {
            await me.publishTrack(track, { source: Track.Source.Camera });
        } catch (error) {
            track.stop();
            throw error;
        }
    } finally {
        clearTimeout(waiting);
        hideBanner(BANNER_CAMERA);
    }
}

// Schaltet das Mikrofon ein: zuerst beim Gerät anfragen, dann veröffentlichen. Der kürzere
// Weg über setMicrophoneEnabled lässt LiveKit schon vor der Geräte-Freigabe eine Spur beim
// Server reservieren. Wird die Freigabe verweigert, nimmt die Bibliothek die Reservierung
// zurück, und ihre nächste Aushandlung mit dem Server scheitert: der Raum baut sich neu
// auf (gemessen am 13.12.2026 mit LiveKit 2.26.3 und Server 1.14.0). Ein schon
// veröffentlichtes, nur stumm geschaltetes Mikrofon wird einfach wieder eingeschaltet.
async function enableMicrophone(current) {
    const me = local();
    const publication = me.getTrackPublication(Track.Source.Microphone);
    if (publication?.track) return publication.unmute();
    const [track] = await me.createTracks({ audio: true });
    // Während der Anfrage wurde der Raum verlassen: das Gerät gleich wieder freigeben
    if (room !== current) return track.stop();
    try {
        return await me.publishTrack(track, { source: Track.Source.Microphone });
    } catch (error) {
        track.stop();
        throw error;
    }
}

function bindRoomEvents(current) {
    // Ereignisse eines abgebauten Raums (etwa nach dem erneuten Beitritt) ignorieren
    const on = (event, handler) => {
        current.on(event, (...args) => {
            if (current === room) handler(...args);
        });
    };

    on(RoomEvent.ParticipantConnected, (participant) => {
        addTile(participant);
        syncPeople();
    });
    on(RoomEvent.ParticipantDisconnected, (participant) => {
        removeTiles(participant);
        syncPeople();
    });
    on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (publication.source === Track.Source.ScreenShare) {
            track.attach(addScreenTile(participant).video);
        } else if (track.kind === Track.Kind.Audio) {
            // Ton läuft über ein eigenes, unsichtbares Element in der Kachel
            const tile = addTile(participant);
            const audio = track.attach();
            audio.classList.add('tile-audio');
            audio.dataset.trackSid = track.sid;
            tile.el.append(audio);
            // Ein Mikrofon, das erst jetzt dazukommt (etwa nach „Erneut versuchen"): die
            // Person ist nicht mehr stumm
            renderTile(tile, participant);
        } else {
            renderTile(addTile(participant), participant);
        }
    });
    on(RoomEvent.TrackUnpublished, (publication, participant) => {
        // Etwa ein ganz zurückgezogenes Mikrofon: dann ist die Person wieder stumm
        if (publication.source !== Track.Source.ScreenShare) renderTile(tiles.get(participant.identity), participant);
    });
    on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        track.detach();
        const tile = tiles.get(participant.identity);
        if (publication.source === Track.Source.ScreenShare) {
            removeTile(`${participant.identity}:screen`);
        } else if (track.kind === Track.Kind.Audio) {
            tile?.el.querySelector(`[data-track-sid="${track.sid}"]`)?.remove();
        } else {
            renderTile(tile, participant);
        }
    });
    on(RoomEvent.TrackMuted, (publication, participant) => {
        renderTile(tiles.get(participant.identity), participant);
        if (!participant.isLocal) return;
        syncControls();
    });
    on(RoomEvent.TrackUnmuted, (publication, participant) => {
        renderTile(tiles.get(participant.identity), participant);
        if (!participant.isLocal) return;
        syncControls();
        if (publication.source === Track.Source.Camera) hintergrund.apply();
    });
    on(RoomEvent.LocalTrackPublished, (publication, participant) => {
        if (publication.source === Track.Source.ScreenShare) {
            publication.track?.attach(addScreenTile(participant).video);
        } else if (publication.source === Track.Source.Camera) {
            hintergrund.apply();
        }
        renderTile(tiles.get(participant.identity), participant);
        syncControls();
    });
    on(RoomEvent.LocalTrackUnpublished, (publication, participant) => {
        if (publication.source === Track.Source.ScreenShare) {
            removeTile(`${participant.identity}:screen`);
        }
        renderTile(tiles.get(participant.identity), participant);
        // Die Freigabe kann auch woanders enden, etwa über die Leiste des Browsers
        syncControls();
    });
    on(RoomEvent.ActiveSpeakersChanged, markSpeakers);
    // Die Verwaltung hat den Zeitraum geändert: Das neue Ende gilt ab sofort
    on(RoomEvent.RoomMetadataChanged, applyRoomEnd);
    on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (topic === CHAT_TOPIC) receiveChatMessage(payload, participant);
        else if (topic === CHAT_HISTORY_TOPIC) receiveChatHistory(payload, participant);
    });
    // Bereits beim Ausfall der Steuerverbindung Bescheid geben, nicht erst wenn
    // auch Ton oder Bild abreißen
    const showReconnectBanner = () => {
        connection.offline();
        showBanner('Verbindung unterbrochen. Es wird versucht, sie wiederherzustellen…', null, BANNER_CONNECTION);
    };
    on(RoomEvent.SignalReconnecting, showReconnectBanner);
    on(RoomEvent.Reconnecting, showReconnectBanner);
    on(RoomEvent.Reconnected, () => hideBanner(BANNER_CONNECTION));
    on(RoomEvent.AudioPlaybackChanged, (playing) => {
        if (!playing) {
            showBanner('Der Ton ist durch den Browser blockiert.', { label: 'Ton einschalten', onClick: () => current.startAudio() }, BANNER_AUDIO);
        }
    });
    on(RoomEvent.MediaDevicesChanged, fillDeviceSelects);
    on(RoomEvent.Disconnected, (reason) => handleDisconnected(reason, current));
}

const showEndedOverlay = () =>
    showOverlay({
        title: 'Dieses Meeting ist beendet',
        text: 'Der Zeitraum ist abgelaufen oder das Meeting wurde von der Verwaltung beendet.',
        actions: [{ label: 'Zur Startseite', primary: true, onClick: resetToJoin }],
    });

const showDisconnectedOverlay = () =>
    showOverlay({
        title: 'Verbindung getrennt',
        text: 'Die Verbindung zum Meeting wurde unterbrochen.',
        actions: [
            { label: 'Erneut beitreten', primary: true, onClick: rejoin },
            { label: 'Zur Startseite', onClick: resetToJoin },
        ],
    });

async function handleDisconnected(reason, current) {
    if (leaving) return;
    clearInterval(clockTimer);
    connection.offline();
    // Ein Hinweis zu Geräten gehört zur abgerissenen Verbindung: nach dem Wiedereintritt
    // werden die Geräte erneut eingeschaltet, und der Hinweis kommt dann zurück, wenn
    // es noch immer nicht geht
    hideBanner(BANNER_DEVICES);

    // Ein kurzer Abriss (WLAN-Wechsel, Neustart des
    // Meeting-Servers) soll nicht gleich eine Schaltfläche erfordern: einmal
    // automatisch erneut beitreten, erst danach nachfragen. Die Entscheidung steht
    // in rejoin.js.
    const plan = planAfterDisconnect({
        reason,
        roomDeleted: DisconnectReason.ROOM_DELETED,
        attempts: autoRejoins,
    });
    if (plan === 'ended') return showEndedOverlay();
    if (plan === 'ask') return showDisconnectedOverlay();
    autoRejoins += 1;
    showOverlay({
        title: 'Verbindung wird wiederhergestellt…',
        busy: true,
        actions: [{ label: 'Abbrechen', onClick: resetToJoin }],
    });
    await new Promise((resolve) => setTimeout(resolve, AUTO_REJOIN_DELAY_MS));
    // In der Zwischenzeit zur Startseite zurückgekehrt oder ein anderes Meeting
    // betreten? Dann gehört die Verbindung nicht mehr zu diesem Raum.
    if (room === current && !roomView.hidden) await rejoin();
}

// ─── Trennen und erneuter Beitritt ──────────────────────────────────────────

// Baut den Raum ab, ohne die Ansicht zu wechseln. keepChat: Der Chat bleibt stehen, weil
// es nach einem Abriss gleich im selben Meeting weitergeht
async function teardown({ keepChat = false } = {}) {
    clearInterval(clockTimer);
    clearInterval(connectionTimer);
    lastStats = null;
    leaving = true;
    const current = room;
    room = null;
    if (current === connecting) {
        // Der Verbindungsaufbau läuft noch. Würde er hier abgerissen, finge der
        // Meeting-Server den Abriss womöglich mitten im Anlegen der Person und behielte
        // sie als stummen Teilnehmer im Raum (am 13.12.2026 in zwei von sechs Läufen des
        // Browser-Tests). Er darf auslaufen, enterRoom trennt danach ordentlich. Hängt
        // er doch, greift die Notbremse.
        setTimeout(() => abandon(current), CANCEL_GRACE_MS);
    } else if (current) {
        try {
            await current.disconnect();
        } catch {
            // schon getrennt
        }
        try {
            current.dispose();
        } catch {
            // ältere SDK-Versionen kennen dispose nicht
        }
    }
    for (const tile of tiles.values()) tile.slot.remove();
    tiles.clear();
    if (!keepChat) clearChat();
    hideBanner();
    hideOverlay();
    if (settingsDialog.open) settingsDialog.close();
    if (hintergrundDialog.open) hintergrundDialog.close();
    if (leaveDialog.open) leaveDialog.close();
    if (keysDialog.open) keysDialog.close();
    // Die Leiste „noch allein" gehört zum Raum
    aloneHint.hidden = true;
    // Die Messung des Mikrofons endet mit dem Raum, dessen Spuren es nicht mehr gibt
    stopMeter();
    meterContext?.close().catch(() => {});
    meterContext = null;
    meterSource = null;
    meterTrack = null;
    meterAnalyser = null;
    // Die Kamera des Raums gibt es nicht mehr, ihre Erkennung damit auch nicht. Eine, die noch auf
    // ihren Hintergrund wartet, kennt der Raum nicht: selbst freigeben
    cameraStart?.track?.stop();
    cameraStart = null;
    hintergrund.reset();
}

async function resetToJoin() {
    await teardown();
    showRoom(false);
    (codeInput.value ? nameInput : codeInput).focus();
}

// Der gerade laufende erneute Beitritt. Ein zweiter Klick (etwa doppelt auf
// „Erneut beitreten") wartet darauf, statt einen zweiten Raum zu öffnen: der erste
// bliebe sonst als stummer Teilnehmer drin.
let rejoining = null;

function rejoin() {
    rejoining ??= rejoinNow().finally(() => {
        rejoining = null;
    });
    return rejoining;
}

// Holt ein neues Token und betritt das Meeting erneut. Liefert false, wenn das
// nicht klappt; der Raum bleibt dann mit Hinweis stehen.
async function rejoinNow() {
    forgetStaleChat();
    await teardown({ keepChat: true });
    // rejoin: Der Server soll für die Rückkehr nach einem Abbruch keinen Gong auslösen
    const response = await request('POST', '/api/join', { code: meeting.code, name: meeting.name, rejoin: true });

    // Ist das Meeting vorbei oder voll, ist erneutes Beitreten zwecklos: zurück
    // zur Einstiegsseite mit Erklärung
    const final = [403, 404, 409, 410].includes(response.status);
    if (!response.ok && final) {
        clearChat();
        showRoom(false);
        showJoinError(joinErrorMessage(response));
        return false;
    }

    const connected = response.ok && (await enterRoom(sessionFrom(response), showDisconnectedOverlay));
    if (!connected) showDisconnectedOverlay();
    return connected;
}

function sessionFrom(response) {
    const { meeting: details, token, url } = response.data;
    return { name: meeting.name, token, url, code: details.code, endsAt: details.endsAt, maxParticipants: details.maxParticipants };
}

function showRoom(visible) {
    leaving = false;
    roomView.hidden = !visible;
    joinView.hidden = visible;
    if (!visible) {
        document.title = 'Meeting beitreten';
        // Wieder auf der Einstiegsseite: der Punkt sagt jetzt den Zustand des Meetings
        refreshMeetingStatus();
    }
}

// ─── Verlassen ──────────────────────────────────────────────────────────────

// Die Schaltfläche fragt zuerst nach: Ein versehentlicher Klick (etwa am Handy) soll
// nicht aus dem Meeting werfen. „Bleiben" steht zuerst und hat den Fokus, Esc wirkt
// wie „Bleiben".
$('#leave').addEventListener('click', () => {
    if (!leaveDialog.open) leaveDialog.showModal();
});
$('#leave-stay').addEventListener('click', () => leaveDialog.close());
$('#leave-confirm').addEventListener('click', async () => {
    leaveDialog.close();
    await resetToJoin();
});

// ─── Kacheln ────────────────────────────────────────────────────────────────

function addTile(participant) {
    const existing = tiles.get(participant.identity);
    if (existing) return existing;

    // Die Zelle (slot) bekommt ihren Platz im Raster und misst ihn, die Kachel darin
    // füllt ihn im Seitenverhältnis 16:9 (siehe style.css, .tile-slot)
    const slot = document.createElement('div');
    slot.className = 'tile-slot';
    slot.innerHTML = `
        <div class="tile">
            <video class="tile-video" autoplay playsinline muted></video>
            <div class="tile-avatar" aria-hidden="true"></div>
            <div class="tile-label"><span class="tile-name"></span><span class="tile-you" hidden>Du</span><span class="tile-mic"></span></div>
        </div>`;
    const el = slot.firstElementChild;
    const tile = {
        slot,
        el,
        identity: participant.identity,
        screen: false,
        video: el.querySelector('.tile-video'),
        avatar: el.querySelector('.tile-avatar'),
        name: el.querySelector('.tile-name'),
        // Das „Du" an der eigenen Kachel
        you: el.querySelector('.tile-you'),
        mic: el.querySelector('.tile-mic'),
    };
    // Das eigene Bild spiegeln, wie man es von Spiegeln kennt
    el.classList.toggle('local', participant.isLocal);
    tiles.set(participant.identity, tile);
    tileStrip.append(slot);
    renderTile(tile, participant);
    layoutTiles();
    return tile;
}

function addScreenTile(participant) {
    const key = `${participant.identity}:screen`;
    const existing = tiles.get(key);
    if (existing) return existing;

    const slot = document.createElement('div');
    slot.className = 'tile-slot tile-slot-screen';
    slot.innerHTML = `
        <div class="tile tile-screen">
            <video class="tile-video" autoplay playsinline muted></video>
            <div class="tile-label"><span class="tile-name"></span></div>
            <button class="icon-button screen-fullscreen" type="button" title="Vollbild" aria-label="Vollbild" aria-pressed="false"></button>
        </div>`;
    const el = slot.firstElementChild;
    const tile = {
        slot,
        el,
        identity: participant.identity,
        screen: true,
        video: el.querySelector('.tile-video'),
        name: el.querySelector('.tile-name'),
        fullscreen: el.querySelector('.screen-fullscreen'),
    };
    tile.name.textContent = `${participant.name || 'Gast'} · Bildschirm`;

    // Vollbild des geteilten Bilds: über die Schaltfläche oder einen Doppelklick aufs Bild.
    // Der Browser verlangt dafür einen Klick des Nutzers
    tile.fullscreen.innerHTML = icon('expand');
    if (document.fullscreenEnabled) {
        tile.fullscreen.addEventListener('click', () => toggleFullscreen(slot));
        slot.addEventListener('dblclick', (event) => {
            if (!event.target.closest('button')) toggleFullscreen(slot);
        });
    } else {
        // Etwa der Safari auf dem iPhone: Er kennt Vollbild nur für Videos
        tile.fullscreen.hidden = true;
    }
    // Die Kachel folgt dem Seitenverhältnis des geteilten Bilds, damit sie es ohne
    // Ränder umschließt (siehe style.css, --bildbreite und --bildhoehe)
    tile.video.addEventListener('resize', () => {
        if (tile.video.videoWidth && tile.video.videoHeight) {
            slot.style.setProperty('--bildbreite', String(tile.video.videoWidth));
            slot.style.setProperty('--bildhoehe', String(tile.video.videoHeight));
            // Ein hochkantes Bild lässt den Kamerabildern darunter weniger Höhe
            layoutTiles();
        }
    });
    tiles.set(key, tile);
    // Die geteilte Ansicht steht oben, alle Kamera darunter
    tilesEl.prepend(slot);
    layoutTiles();
    return tile;
}

// Zeigt die Zelle des geteilten Bilds auf dem ganzen Bildschirm oder beendet das
// Vollbild wieder. Verweigert der Browser es, sagt ein kurzer Hinweis Bescheid, statt
// dass nichts geschieht
async function toggleFullscreen(slot) {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await slot.requestFullscreen();
    } catch {
        showNotice('Vollbild ist hier nicht möglich.');
    }
}

// Die Schaltflächen folgen dem Zustand, auch wenn das Vollbild anders endet (Esc) oder
// die Zelle aus dem Vollbild größer und kleiner wird
document.addEventListener('fullscreenchange', () => {
    for (const tile of tiles.values()) {
        if (!tile.screen) continue;
        const on = document.fullscreenElement === tile.slot;
        tile.fullscreen.setAttribute('aria-pressed', String(on));
        tile.fullscreen.innerHTML = icon(on ? 'collapse' : 'expand');
        tile.fullscreen.title = on ? 'Vollbild beenden' : 'Vollbild';
        tile.fullscreen.setAttribute('aria-label', tile.fullscreen.title);
    }
    layoutTilesSettled();
});

// Gleicht eine Kachel mit dem Zustand des Teilnehmers ab: Bild an, wenn die Kamera
// an ist, sonst Anfangsbuchstabe; Mikrofon-Symbol nach Stummschaltung.
function renderTile(tile, participant) {
    if (!tile || !participant) return;
    const publication = participant.getTrackPublication(Track.Source.Camera);
    const track = publication?.track;
    const showVideo = Boolean(track && !publication.isMuted);
    if (showVideo) {
        if (tile.video.srcObject !== track.mediaStream) track.attach(tile.video);
    } else if (tile.video.srcObject) {
        tile.video.srcObject = null;
    }
    tile.el.classList.toggle('no-video', !showVideo);

    const name = participant.name || 'Gast';
    tile.name.textContent = name;
    // An der eigenen Kachel steht „Du"
    tile.you.hidden = !participant.isLocal;
    tile.avatar.textContent = [...name][0].toUpperCase();
    const microphone = participant.getTrackPublication(Track.Source.Microphone);
    tile.el.classList.toggle('muted', !microphone || microphone.isMuted);
    tile.mic.innerHTML = icon('micOff');
}

function removeTile(key) {
    const tile = tiles.get(key);
    if (!tile) return;
    tile.slot.remove();
    tiles.delete(key);
    layoutTiles();
}

function removeTiles(participant) {
    for (const key of [...tiles.keys()]) {
        if (tiles.get(key).identity === participant.identity) removeTile(key);
    }
}

function layoutTiles() {
    const all = [...tiles.values()];
    const screen = all.find((tile) => tile.screen);
    const hasScreen = Boolean(screen);
    tilesEl.classList.toggle('has-screen', hasScreen);
    const count = all.filter((tile) => !tile.screen).length;
    tilesEl.dataset.count = String(count);
    if (!count) return;

    const gap = Number.parseFloat(getComputedStyle(tileStrip).rowGap) || 0;

    // Flach quer (Handy quer) mit geteiltem Bild: Bild links, die Kamerabilder rechts
    // daneben. Größe und Spaltenzahl rechnet fitStrip (derselbe Fensterfall wie in
    // style.css, der Block für flache Fenster; dort gelten die beiden Maße)
    if (hasScreen && window.matchMedia(FLAT_LANDSCAPE).matches) {
        const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const cap = PREVIEW_REM * rem;
        // Bei vielen Personen darf der Streifen breiter werden, sonst wären die Bilder winzig
        const maxWidth = Math.max(2 * cap + gap, tilesEl.clientWidth * 0.4);
        const fit = fitStrip({ count, maxWidth, maxHeight: tileStrip.clientHeight, gap, cap });
        tileStrip.style.setProperty('--vorschau-spalten', String(fit.columns));
        tileStrip.style.setProperty('--vorschau-breite', `${fit.tileWidth}px`);
        tilesEl.classList.toggle('kacheln-klein', fit.tileWidth < SMALL_TILE_PX);
        return;
    }

    // Sonst stehen die Kamerabilder unter dem geteilten Bild. Es bekommt höchstens 60 % der
    // Höhe; im Rest müssen alle Kamerabilder Platz finden. Bei wenigen Personen gilt ihre
    // feste Größe aus style.css, erst bei vielen werden sie so klein wie hier gerechnet
    if (hasScreen) {
        const ratio = screen.video.videoWidth && screen.video.videoHeight ? screen.video.videoWidth / screen.video.videoHeight : TILE_RATIO;
        const width = tilesEl.clientWidth;
        const screenHeight = Math.min(tilesEl.clientHeight * 0.6, width / ratio);
        const fit = fitTiles({ count, width, height: tilesEl.clientHeight - gap - screenHeight, gap, fillShare: 1 });
        tileStrip.style.setProperty('--vorschau-breite', `${fit.tileWidth}px`);
        tilesEl.classList.toggle('kacheln-klein', fit.tileWidth < SMALL_TILE_PX);
        return;
    }

    // Ohne geteiltes Bild wird die Kachelbreite aus der Fläche gerechnet
    const { tileWidth } = fitTiles({ count, width: tileStrip.clientWidth, height: tileStrip.clientHeight, gap });
    tileStrip.style.setProperty('--kachel-breite', `${tileWidth}px`);
    tilesEl.classList.toggle('kacheln-klein', tileWidth < SMALL_TILE_PX);
}

// Ändert sich die Fläche (Fenster, Drehung des Handys, Chat), rechnet die Wand neu
// Nach einer Änderung der Fenstergröße rechnet der Browser das Layout in mehreren
// Schritten neu (etwa beim Wechsel zwischen Handy- und Fensterdarstellung; am Handy
// auch, wenn die Adresszeile ein- oder ausgeblendet wird). Die erste Messung sieht
// mitunter noch einen Zwischenstand, und die Kacheln blieben zu groß (am 13.12.2026
// einmal im Browser-Test: 807 px breite Kacheln in einem 360 px breiten Fenster).
// Darum wird nach jeder Änderung noch dreimal nachgerechnet.
let settleTimers = [];
function layoutTilesSettled() {
    layoutTiles();
    for (const timer of settleTimers) clearTimeout(timer);
    settleTimers = [120, 400, 1000].map((delay) => setTimeout(layoutTiles, delay));
}

if ('ResizeObserver' in window) new ResizeObserver(layoutTilesSettled).observe(tileStrip);
window.addEventListener('resize', layoutTilesSettled);

function markSpeakers(speakers) {
    const active = new Set(speakers.map((participant) => participant.identity));
    for (const tile of tiles.values()) {
        tile.el.classList.toggle('speaking', !tile.screen && active.has(tile.identity));
    }
}

function syncPeople() {
    const count = 1 + (room?.remoteParticipants.size || 0);
    roomPeople.innerHTML = `${icon('users')}<span>${count} / ${maxParticipants}</span>`;
    // Wer allein ist, weiß oft nicht, wie die anderen beitreten: Die Leiste sagt es und
    // kopiert den Link
    aloneHint.hidden = count > 1;
}

// ─── Einladungslink ─────────────────────────────────────────────────────────

// Der Link, mit dem andere beitreten: diese Seite mit ausgefüllter Meeting-Zahl
const inviteLink = () => `${location.origin}/${meeting.code}`;
const copy = createCopier();

// Klappt das Kopieren nicht (etwa ohne HTTPS), steht der Link da, um ihn abzuschreiben
const showLink = () => showBanner(`Kopieren wird vom Browser nicht unterstützt. Der Link lautet: ${inviteLink()}`);

$('#alone-copy').addEventListener('click', (event) => copy(event.currentTarget, inviteLink(), showLink));
roomCode.addEventListener('click', () => copy(roomCode, inviteLink(), showLink));

// ─── Schaltflächen ──────────────────────────────────────────────────────────

const controls = {
    mic: $('#toggle-mic'),
    camera: $('#toggle-camera'),
    screen: $('#toggle-screen'),
};
const CONTROL_LABELS = {
    [Track.Source.Microphone]: ['Mikrofon', 'Mikrofon aus'],
    [Track.Source.Camera]: ['Kamera', 'Kamera aus'],
    [Track.Source.ScreenShare]: ['Teilen beenden', 'Bildschirm teilen'],
};
const CONTROL_ICONS = {
    [Track.Source.Microphone]: ['mic', 'micOff'],
    [Track.Source.Camera]: ['camera', 'cameraOff'],
    [Track.Source.ScreenShare]: ['screen', 'screen'],
};
const CONTROL_METHODS = {
    [Track.Source.Microphone]: 'setMicrophoneEnabled',
    [Track.Source.Camera]: 'setCameraEnabled',
    [Track.Source.ScreenShare]: 'setScreenShareEnabled',
};
const CONTROL_ENTRIES = [
    [controls.mic, Track.Source.Microphone],
    [controls.camera, Track.Source.Camera],
    [controls.screen, Track.Source.ScreenShare],
];
// Das Tastaturkürzel jeder Bediensache (Kennungen aus shortcuts.js)
const SHORTCUT_OF = {
    [Track.Source.Microphone]: 'mic',
    [Track.Source.Camera]: 'camera',
    [Track.Source.ScreenShare]: 'screen',
};

// Die Tasten der Kürzel als Text. Am Mac heißen sie ⌘ statt Strg
const MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
const KEYS = Object.fromEntries([HELP, ...SHORTCUTS].map((shortcut) => [shortcut.id, keyLabel(shortcut, { mac: MAC })]));
// Hinweise auf Kürzel gibt es nur auf Geräten mit Tastatur (Feld hasKeyboard); der Zweck
// einer Schaltfläche als Hinweis: dort mit Kürzel, sonst nur der Zweck
const hasKeyboard = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const hint = (purpose, id) => (hasKeyboard ? `${purpose} · ${KEYS[id]}` : purpose);

function syncControls() {
    for (const [button, source] of CONTROL_ENTRIES) {
        const on = isOn(source);
        const [onLabel, offLabel] = CONTROL_LABELS[source];
        const [onIcon, offIcon] = CONTROL_ICONS[source];
        const isScreen = source === Track.Source.ScreenShare;
        button.setAttribute('aria-pressed', String(on));
        // Rot nur bei ausgeschaltetem Mikrofon und Kamera: ein nicht geteilter
        // Bildschirm ist kein Alarmzustand, ein geteilter dafür hervorgehoben
        button.classList.toggle('off', !on && !isScreen);
        button.classList.toggle('active', on && isScreen);
        button.querySelector('.control-icon').innerHTML = icon(on ? onIcon : offIcon);
        button.querySelector('.control-label').textContent = on ? onLabel : offLabel;
        // Der Hinweis beim Daraufzeigen nennt dasselbe wie die Aufschrift, die in
        // schmalen Fenstern fehlt, und dazu das Tastaturkürzel
        button.title = hint(on ? onLabel : offLabel, SHORTCUT_OF[source]);
    }
}
syncControls();

// Bildschirm teilen, mit Ton, soweit der Browser ihn mitliefert: Etwa ein Video oder ein
// Anruf im geteilten Fenster ist dann für die anderen zu hören. Ob der Ton mitgeht,
// fragt der Browser in seiner Auswahl ab („Auch Systemaudio teilen", „Tab-Audio teilen").
async function setScreenSharing(on) {
    try {
        await local().setScreenShareEnabled(on, on ? { audio: true } : undefined);
    } catch (error) {
        // Abbrechen in der Auswahl des Browsers ist keine Störung und braucht keinen zweiten Versuch
        if (!on || error?.name === 'NotAllowedError') throw error;
        console.warn('Bildschirm teilen mit Ton schlug fehl, ohne Ton erneut:', error?.name, error?.message);
        // Dieser Browser kommt mit der Ton-Angabe nicht zurecht: ohne Ton noch einmal
        await local().setScreenShareEnabled(true);
    }
}

for (const [button, source] of CONTROL_ENTRIES) {
    button.addEventListener('click', async () => {
        if (!room) return;
        try {
            // Das Mikrofon wird über den eigenen Weg eingeschaltet (siehe enableMicrophone)
            if (source === Track.Source.Microphone && !isOn(source)) await enableMicrophone(room);
            // Ebenso die Kamera: nie ohne den gewählten Hintergrund (siehe startCamera)
            else if (source === Track.Source.Camera && !isOn(source)) await enableCamera(room);
            else if (source === Track.Source.ScreenShare) await setScreenSharing(!isOn(source));
            else await local()[CONTROL_METHODS[source]](!isOn(source));
        } catch (error) {
            // Abgebrochene Bildschirmauswahl ist keine Störung
            if (source !== Track.Source.ScreenShare) {
                showBanner('Der Zugriff wurde verweigert. Bitte Kamera und Mikrofon im Browser freigeben.', {
                    label: 'Erneut versuchen',
                    onClick: publishDevices,
                }, BANNER_DEVICES);
            }
        }
        syncControls();
    });
}

// Was der Browser nicht kann, wird nicht angeboten: ältere Handy-Browser etwa
// kennen keine Bildschirmfreigabe
if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') controls.screen.hidden = true;

// ─── Tastaturkürzel ─────────────────────────────────────────────────────────
// shortcuts.js kennt die Kürzel und ihre Tasten. Hinweise darauf gibt es nur auf Geräten
// mit Tastatur: Am Handy gibt es kein Daraufzeigen, und die Übersicht wäre nutzlos.

$('#toggle-chat').title = hint('Chat', 'chat');
$('#leave').title = hint('Meeting verlassen', 'leave');
$('#keys-open').hidden = !hasKeyboard;

// Die Übersicht: zu jeder Sache ihre Tasten
$('#keys-list').replaceChildren(
    ...[HELP, ...SHORTCUTS].map((shortcut) => {
        const row = document.createElement('div');
        const purpose = document.createElement('dt');
        purpose.textContent = shortcut.label;
        const keys = document.createElement('dd');
        // „Strg + Umschalt + B" sind drei Tasten, „?" eine
        for (const key of KEYS[shortcut.id].split(' + ')) {
            const element = document.createElement('kbd');
            element.textContent = key;
            keys.append(element);
        }
        row.append(purpose, keys);
        return row;
    }),
);
$('#keys-open').addEventListener('click', () => {
    settingsDialog.close();
    keysDialog.showModal();
});
$('#keys-close').addEventListener('click', () => keysDialog.close());

// Was ein Kürzel auslöst: die Schaltfläche der Sache, als wäre sie angeklickt
function runShortcut(id) {
    if (id === 'help') return keysDialog.showModal();
    if (id === 'fullscreen') {
        const screen = [...tiles.values()].find((tile) => tile.screen);
        if (screen && !screen.fullscreen.hidden) return screen.fullscreen.click();
        return;
    }
    const buttons = { mic: controls.mic, camera: controls.camera, screen: controls.screen, chat: $('#toggle-chat'), leave: $('#leave') };
    // Was dieser Browser nicht kann, ist nicht zu haben (etwa Bildschirm teilen am Handy)
    if (buttons[id] && !buttons[id].hidden) buttons[id].click();
}

const CHAT_KEYS = SHORTCUTS.find((shortcut) => shortcut.id === 'chat');

document.addEventListener('keydown', (event) => {
    // Gehaltene Tasten wiederholen sich; ein halb getipptes Zeichen (etwa mit einer
    // Toten Taste) gehört nicht hierher
    if (event.repeat || event.isComposing) return;
    // Im Chat-Feld gilt weiterhin das Kürzel des Chats: Es schließt ihn dann
    const target = event.target === chatInput && event.code === CHAT_KEYS.code ? null : event.target;
    const id = matchShortcut({ ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey, code: event.code, target });
    if (!id || !room || roomView.hidden) return;
    // Ein offenes Fenster oder ein Hinweis über allem hat den Vorrang, Esc schließt es
    if (!overlayEl.hidden || document.querySelector('dialog[open]')) return;
    // Sonst nähme der Browser die Taste für sich: Strg + D etwa merkte er als Lesezeichen
    event.preventDefault();
    runShortcut(id);
});

// ─── Chat ───────────────────────────────────────────────────────────────────

$('#toggle-chat').addEventListener('click', () => setChatOpen(chatEl.hidden));
$('#chat-close').addEventListener('click', () => setChatOpen(false));

chatEl.querySelector('#chat-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = cleanChatText(chatInput.value);
    if (!text || !room) return;
    chatInput.value = '';
    try {
        const message = { id: newChatId(), name: meeting.name, text };
        await local().publishData(encodeChatMessage(text, message.id), { reliable: true, topic: CHAT_TOPIC });
        // Auf dem Server bleibt sie, solange das Meeting besteht
        storeChatMessage(meeting.code, message).then((response) => {
            if (!response.ok && room) showNotice('Die Nachricht ist angekommen, wurde aber nicht gespeichert.');
        });
        addChatMessage(message, true);
    } catch {
        // Der Text ist nicht verloren: er steht wieder im Feld
        if (chatInput.value === '') chatInput.value = text;
        showBanner('Die Nachricht konnte nicht gesendet werden.');
    }
});

function receiveChatMessage(payload, participant) {
    // Dass eine Nachricht entfernt wurde, glaubt die Seite nur dem Server (ohne Teilnehmer)
    const removed = participant ? null : decodeChatRemoval(payload);
    if (removed) return dropChatMessage(removed);
    const message = decodeChatMessage(payload);
    if (!message) return;

    // Ohne Teilnehmer kommt die Nachricht vom Server: Jemand schrieb sie im Vorabchat
    const sender = participant?.name || message.name || 'Gast';
    // Vom Server kann auch eine eigene kommen: gerade vor dem Beitritt oder in einem zweiten
    // Fenster geschrieben
    const own = !participant && isOwnMessage(message);
    // Schon mit dem Verlauf gekommen?
    if (!addChatMessage({ id: message.id, name: sender, text: message.text }, own)) return;
    if (chatEl.hidden && !own) {
        unread.add();
        updateChatBadge();
        // Für Vorlesegeräte: die Zahl allein im Zähler wird nicht vorgelesen
        chatHint.textContent = `Neue Nachricht von ${sender}: ${message.text}`;
    }
}

// Nimmt eine entfernte Nachricht aus dem Chat
function dropChatMessage(id) {
    if (!chatLog.remove(id)) return;
    const item = [...chatMessages.children].find((element) => element.dataset.id === id);
    // Stand der Fokus auf dem x, käme er sonst abhanden
    if (item?.contains(document.activeElement)) chatInput.focus();
    item?.remove();
}

// Nimmt eine gerade geschriebene Nachricht auf und zeigt sie mit Uhrzeit. Liefert false,
// wenn sie schon da ist
function addChatMessage(message, own) {
    const entry = { ...message, at: new Date().toISOString() };
    if (!chatLog.add(entry)) return false;
    appendChatMessage(entry, own);
    return true;
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');

// Ein zufälliger Wert, den sich dieser Browser merkt
function rememberedId(name, fresh) {
    try {
        const stored = localStorage.getItem(name);
        if (/^[0-9a-f]+$/.test(stored ?? '') && stored.length === fresh.length) return stored;
        localStorage.setItem(name, fresh);
    } catch {
        // Ohne Speicher gilt er bis zum Neuladen
    }
    return fresh;
}

// Kennzeichen dieses Browsers. Damit beginnt die Kennung jeder eigenen Nachricht: So stehen
// sie auch nach dem Neuladen und im Vorabchat noch Tage später als eigene da
const chatOwner = rememberedId('meet:chat-kennzeichen', randomId());
// Das Kennzeichen sehen alle. Zum Entfernen verlangt der Server deshalb diesen Schlüssel, den
// sonst niemand kennt
const chatKey = rememberedId('meet:chat-schluessel', randomId() + randomId());

const newChatId = () => `${chatOwner}-${randomId()}`;
const isOwnMessage = ({ id }) => Boolean(id?.startsWith(`${chatOwner}-`));

// Gleicht den Chat nach dem Betreten mit den anderen ab. Wer nach einem Abriss zurückkommt,
// gibt zuerst weiter, was er selbst noch hat: Vielleicht waren die anderen inzwischen
// draußen. Dann fragt er nach dem, was ihm fehlt. Die Frage kann verloren gehen, solange
// die Leitungen noch im Aufbau sind, deshalb wird sie wiederholt
async function syncChatHistory(current) {
    historyAnswered = false;
    // Der Server hat den Chat, auch das vorab Geschriebene
    if (await loadStoredChat(current)) return;
    if (room !== current) return;
    if (chatLog.messages.length) await sendChatHistory(current);
    for (let attempt = 0; attempt < HISTORY_ATTEMPTS; attempt += 1) {
        if (room !== current || historyAnswered || current.remoteParticipants.size === 0) return;
        try {
            await current.localParticipant.publishData(encodeHistoryRequest(), { reliable: true, topic: CHAT_HISTORY_TOPIC });
        } catch {
            // Beim nächsten Versuch
        }
        await new Promise((resolve) => setTimeout(resolve, HISTORY_RETRY_MS));
    }
}

// Holt den gespeicherten Chat in den Raum. Liefert false, wenn das nicht ging: Dann hilft
// der Weg über die anderen im Meeting
async function loadStoredChat(current) {
    // Was nach einem Abriss noch dasteht, kann inzwischen entfernt worden sein
    const before = chatLog.messages.map(({ id }) => id);
    const response = await request('GET', `/api/meetings/${meeting.code}/chat`);
    if (!response.ok) return false;
    if (room !== current) return true;
    const stored = readStoredChat(response.data);
    const known = new Set(stored.map(({ id }) => id));
    for (const id of before) if (!known.has(id)) dropChatMessage(id);
    if (chatLog.merge({ after: null, messages: stored }) > 0) renderChat();
    return true;
}

// Schickt den Verlauf an eine Person, ohne Angabe an alle
async function sendChatHistory(current, identity) {
    const options = { reliable: true, topic: CHAT_HISTORY_TOPIC, ...(identity ? { destinationIdentities: [identity] } : {}) };
    try {
        for (const packet of encodeChatHistory(chatLog.messages)) {
            if (room !== current) return;
            await current.localParticipant.publishData(packet, options);
        }
    } catch {
        // Die andere Seite fragt noch einmal, und andere im Meeting antworten auch
    }
}

function receiveChatHistory(payload, participant) {
    const packet = decodeChatHistory(payload);
    if (!packet) return;
    if (packet.ask) {
        sendChatHistory(room, participant?.identity);
        return;
    }
    historyAnswered = true;
    // Der Verlauf zählt nicht als ungelesen: Der Zähler steht für das, was neu geschrieben wird
    if (chatLog.merge(packet) > 0) renderChat();
}

// Baut die Liste neu auf, wenn Nachrichten in ihrer Mitte dazukamen
function renderChat() {
    chatMessages.replaceChildren();
    for (const message of chatLog.messages) appendChatMessage(message, isOwnMessage(message));
}

function clearChat() {
    chatLog.clear();
    chatMessages.replaceChildren();
    unread.reset();
    updateChatBadge();
}

// Verwirft den eigenen Verlauf, wenn die Verbindung zu lange weg war (siehe CHAT_KEEP_MS).
// Liefert, ob es so war
function forgetStaleChat() {
    if (Date.now() - chatSeenAt <= CHAT_KEEP_MS) return false;
    clearChat();
    return true;
}

function setChatOpen(open) {
    chatEl.hidden = !open;
    $('#toggle-chat').setAttribute('aria-pressed', String(open));
    if (open) {
        unread.reset();
        updateChatBadge();
        chatInput.focus();
    } else if (chatEl.contains(document.activeElement)) {
        // Stand der Fokus im Chat (etwa in seinem Feld), kommt er zur Chat-Schaltfläche:
        // Ein Verborgenes darf ihn nicht behalten, sonst gälten die Tastaturkürzel nicht
        // mehr, bis jemand klickt (am 13.12.2026 im Browser-Test gesehen)
        $('#toggle-chat').focus();
    }
}

function updateChatBadge() {
    chatBadge.textContent = String(unread.count);
    chatBadge.hidden = unread.count === 0;
}

function appendChatMessage({ id, name, text, at }, own, list = chatMessages) {
    const item = document.createElement('li');
    item.className = `chat-message${own ? ' own' : ''}`;
    if (id) item.dataset.id = id;
    const sender = document.createElement('span');
    sender.className = 'chat-sender';
    sender.textContent = at ? `${name} · ${formatDateTime(at)}` : name;
    const body = document.createElement('p');
    body.textContent = text;
    item.append(sender, body);
    if (own && id) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'icon-button chat-remove';
        remove.title = 'Nachricht entfernen';
        remove.setAttribute('aria-label', `Nachricht entfernen: ${text}`);
        remove.innerHTML = icon('close');
        remove.addEventListener('click', async () => {
            remove.disabled = true;
            await removeOwnMessage(id);
            remove.disabled = false;
        });
        item.append(remove);
    }
    list.append(item);
    list.scrollTop = list.scrollHeight;
}

// ─── Hintergrund ────────────────────────────────────────────────────────────

const hintergrundButton = $('#toggle-hintergrund');
const hintergrundDialog = $('#hintergrund-dialog');
const hintergrundGrid = $('#hintergrund-grid');
const hintergrundStatus = $('#hintergrund-status');
const hintergrundMessage = $('#hintergrund-message');
const hintergrundFile = $('#hintergrund-datei');
// Größtes eigenes Bild, das angenommen wird
const OWN_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

// Der Browser-Speicher ist bei manchen Privatsphäre-Einstellungen gesperrt
const safeStorage = () => {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
};

const hintergrund = createBackgroundManager({
    getCameraTrack: () => {
        // Eine Kamera, die auf ihren Hintergrund wartet, sendet noch nicht
        if (cameraStart?.track) return cameraStart.track;
        const publication = local()?.getTrackPublication(Track.Source.Camera);
        // Bei ausgeschalteter Kamera läuft die Erkennung nicht
        const track = publication && !publication.isMuted ? publication.track : undefined;
        // Eine Spur, die gerade endet (etwa weil die Kamera neu gestartet wird), taugt nicht
        return track?.mediaStreamTrack?.readyState === 'live' ? track : undefined;
    },
    loadCatalog: async () => {
        const response = await fetch(CATALOG_URL);
        if (!response.ok) throw new Error(`Verzeichnis nicht ladbar (${response.status})`);
        return parseCatalog(await response.json());
    },
    storage: safeStorage(),
    notify: {
        busy: (busy) => {
            showHintergrundStatus(busy ? (hintergrund.isApplied ? 'Wird umgeschaltet…' : `Filter wird geladen, einmalig rund ${hintergrundFilter().mb} MB…`) : null);
            if (busy) {
                showHintergrundError(null);
                // Eine neue Wahl richtet die Erkennung neu: ein Hinweis auf ihren Ausfall hat sich erledigt
                hideBanner(BANNER_HINTERGRUND);
            }
        },
        error: (text) => (hintergrundDialog.open ? showHintergrundError(text) : showBanner(text)),
        // Die Grafikkarte reicht für den Standardfilter nicht, es läuft also keiner. Das darf niemandem
        // entgehen, der einen Hintergrund gewählt hat: Die anderen sehen den echten Raum
        weak: ({ karte }) => {
            const text = `Dein Hintergrund ist aus, die anderen sehen deinen echten Raum: ${karte ? `Die Grafikkarte „${karte}" ist für den Standardfilter zu schwach.` : 'Für den Standardfilter fehlt eine Grafikkarte.'}`;
            if (hintergrundDialog.open) showHintergrundError(`${text} Wähle oben einen anderen Filter, etwa „LiteMatte".`);
            else showBanner(text, { label: 'Filter wählen', onClick: openHintergrund }, BANNER_HINTERGRUND);
            renderHintergrundGrid();
            syncHintergrund();
            syncHintergrundRegler();
        },
        failure: (error) => console.error('Hintergrund:', error),
    },
});

// Versagt die Erkennung an jedem Bild (etwa die Grafikkarte ist ausgefallen), lässt sie das
// Kamerabild bewusst nicht unverändert durch: Die anderen sähen sonst den Raum, den die
// Person verbergen will. Sie überspringt die Bilder, und diese Person muss es erfahren
window.addEventListener(AUSFALL_EVENT, () => showBanner('Der Hintergrund funktioniert gerade nicht, die anderen sehen von dir kein Bild. Wähle unter „Hintergrund" etwas anderes oder „Ohne".', null, BANNER_HINTERGRUND));
window.addEventListener(ERHOLT_EVENT, () => hideBanner(BANNER_HINTERGRUND));

// Nur zeigen, was dieser Browser auch ausführen kann
if (isBackgroundSupported()) hintergrundButton.hidden = false;
syncHintergrund();

hintergrundButton.addEventListener('click', openHintergrund);
// Der gewählte Filter (STAGES in background.js)
function hintergrundFilter() {
    return STAGES.find(({ value }) => value === hintergrund.stage);
}

// Jede Wahl gilt schon; „Übernehmen und schließen" ist der Ausgang, den man dafür sucht
for (const button of [$('#hintergrund-close'), $('#hintergrund-fertig')]) button.addEventListener('click', () => hintergrundDialog.close());

async function openHintergrund() {
    if (hintergrundDialog.open) return;
    hintergrundDialog.showModal();
    renderHintergrundGrid();
    syncHintergrundRegler();
    if (hintergrundFein.open) startHintergrundBild();
    try {
        const entries = await hintergrund.loadCatalog();
        if (!entries.length) showHintergrundError('Die Hintergrundbilder konnten nicht geladen werden.');
    } catch {
        showHintergrundError('Die Hintergrundbilder konnten nicht geladen werden.');
    }
    // Erst nach dem Laden: erst jetzt kennen die Einträge ihr Vorschaubild
    if (hintergrundDialog.open) renderHintergrundGrid();
}

// Gleicht die Schaltfläche mit der Wahl ab: hervorgehoben, solange ein Hintergrund aktiv ist
function syncHintergrund() {
    const on = hintergrund.choice.typ !== 'aus';
    hintergrundButton.classList.toggle('active', on);
    hintergrundButton.setAttribute('aria-pressed', String(on));
}

function showHintergrundStatus(text) {
    hintergrundStatus.textContent = text || '';
    hintergrundStatus.hidden = !text;
}

function showHintergrundError(text) {
    hintergrundMessage.textContent = text || '';
    hintergrundMessage.hidden = !text;
}

// Eine Kachel der Auswahl. Vorschau ist ein Symbol oder die Adresse eines Bildes.
function hintergrundTile(value, name, preview, onClick = () => chooseHintergrund(value)) {
    const choice = hintergrund.choice;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hintergrund-wahl';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(value.typ === choice.typ && value.id === choice.id));

    const frame = document.createElement('span');
    frame.className = 'hintergrund-vorschau';
    if (preview.image) {
        const image = document.createElement('img');
        image.src = preview.image;
        image.alt = '';
        frame.append(image);
        frame.classList.toggle('weichzeichner', Boolean(preview.blur));
    } else {
        frame.innerHTML = icon(preview.icon);
    }

    const label = document.createElement('span');
    label.className = 'hintergrund-name';
    label.textContent = name;
    button.append(frame, label);
    button.addEventListener('click', onClick);
    return button;
}

// Baut die Auswahl auf: ohne, Weichzeichner, die angebotenen Bilder, eigenes Bild
function renderHintergrundGrid() {
    const offered = hintergrund.catalog ?? [];
    const first = offered[0]?.thumb;
    // Der Weichzeichner zeigt sein Wirken anhand des ersten angebotenen Bildes
    const blurPreview = first ? { image: first, blur: true } : { icon: 'hintergrund' };

    // Eigenes Bild: ohne Bild, oder wenn es schon gewählt ist, kommt die Dateiauswahl
    const own = { typ: 'bild', id: OWN_IMAGE_ID };
    const ownChosen = hintergrund.choice.typ === 'bild' && hintergrund.choice.id === OWN_IMAGE_ID;
    const pick = !hintergrund.ownImage || ownChosen;
    const ownTile = hintergrundTile(own, 'Eigenes Bild', hintergrund.ownImage ? { image: hintergrund.ownImage } : { icon: 'plus' }, pick ? () => hintergrundFile.click() : undefined);
    if (pick) {
        ownTile.title = hintergrund.ownImage ? 'Anderes Bild auswählen' : 'Bild vom eigenen Gerät auswählen';
        ownTile.setAttribute('aria-checked', String(ownChosen));
    }

    hintergrundGrid.replaceChildren(
        hintergrundTile(OFF, 'Ohne', { icon: 'hintergrundAus' }),
        hintergrundTile(BLUR, 'Weichzeichner', blurPreview),
        ...offered.map((entry) => hintergrundTile({ typ: 'bild', id: entry.id }, entry.name, { image: entry.thumb })),
        ownTile,
    );
}

async function chooseHintergrund(value) {
    // select() merkt sich die Wahl sofort, das Einrichten dauert dagegen einen Moment
    const applied = hintergrund.select(value);
    // „Ohne": Die Kamera muss nicht mehr auf den Hintergrund warten
    if (value.typ === 'aus') cameraStart?.skip?.();
    // Ein Hinweis zum bisherigen Hintergrund hat sich mit jeder neuen Wahl erledigt, auch mit „Ohne"
    hideBanner(BANNER_HINTERGRUND);
    renderHintergrundGrid();
    syncHintergrund();
    syncHintergrundRegler();
    const ok = await applied;
    // Nach einem Fehlschlag steht die Wahl wieder auf „aus": Auswahl und Schaltfläche folgen
    renderHintergrundGrid();
    syncHintergrund();
    syncHintergrundRegler();
    return ok;
}

hintergrundFile.addEventListener('change', async () => {
    const file = hintergrundFile.files?.[0];
    hintergrundFile.value = '';
    if (!file) return;
    showHintergrundError(null);
    if (file.size > OWN_IMAGE_MAX_BYTES) return showHintergrundError('Das Bild ist zu groß (höchstens 25 MB).');
    try {
        await hintergrund.setOwnImage(file);
    } catch (error) {
        return showHintergrundError(error.message || 'Das Bild konnte nicht gelesen werden.');
    }
    await chooseHintergrund({ typ: 'bild', id: OWN_IMAGE_ID });
});

// Feineinstellung: Regler zum Ausprobieren, daneben das eigene Bild, wie es die anderen sehen.
// Die Werte bleiben in diesem Browser
const hintergrundFein = $('#hintergrund-fein');
const hintergrundBild = $('#hintergrund-bild');
const hintergrundStufe = $('#hintergrund-stufe');
// Namen der Stufen für die Anzeige, was gerade rechnet (STUFEN in hintergrund/stufe.js)
const STUFEN_NAMEN = { 'modnet-gross': 'Stark', 'modnet-klein': 'Stark, verkleinert', 'mediapipe-fein': 'Fein', mediapipe: 'Klein', ...Object.fromEntries(STAGES.filter(({ fertig }) => fertig).map(({ value, name }) => [value, name])) };
let hintergrundSpur = null;
let hintergrundUhr = null;

const hintergrundRegler = TUNING.map(({ id, name, min, max, unit, hint }) => {
    const field = document.createElement('label');
    field.className = 'regler';
    const label = document.createElement('span');
    label.className = 'field-label';
    label.textContent = name;
    const output = document.createElement('output');
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min, max, step: 1, id: `regler-${id}` });
    const note = document.createElement('small');
    note.textContent = hint;
    field.append(label, output, input, note);
    input.addEventListener('input', () => {
        hintergrund.setTuning({ ...hintergrund.tuning, [id]: Number(input.value) });
        syncHintergrundRegler();
    });
    return { id, unit, field, input, output };
});
$('#hintergrund-regler').append(...hintergrundRegler.map(({ field }) => field));
// Zuerst der Standard, darunter die Filter, die man von Hand wählt
hintergrundStufe.append(...STAGES.filter(({ value }) => value === DEFAULT_STAGE).map(({ value, name }) => new Option(name, value)));
for (const [label, fertig] of [['Fertige Lösungen', true], ['Eigene Erkennung', false]]) {
    const gruppe = Object.assign(document.createElement('optgroup'), { label });
    gruppe.append(...STAGES.filter((stage) => stage.value !== DEFAULT_STAGE && Boolean(stage.fertig) === fertig).map(({ value, name }) => new Option(name, value)));
    hintergrundStufe.append(gruppe);
}

function syncHintergrundRegler() {
    const { fertig = false, immerGleichWeich = false, hint } = hintergrundFilter();
    for (const { id, unit, field, input, output } of hintergrundRegler) {
        input.value = hintergrund.tuning[id];
        output.textContent = [hintergrund.tuning[id], unit].filter((part) => part !== '').join(' ');
        // Eine fertige Lösung glättet selbst; nur die Stärke des Weichzeichners gilt meist auch dort
        input.disabled = fertig && (id !== 'unschaerfe' || immerGleichWeich);
        field.classList.toggle('aus', input.disabled);
    }
    hintergrundStufe.value = hintergrund.stage;
    $('#hintergrund-stufe-hinweis').textContent = hintergrundHinweis(hint);
    $('#hintergrund-regler-hinweis').textContent = fertig ? 'Die grauen Regler gelten nur für die eigene Erkennung.' : 'Jede Änderung wirkt sofort und bleibt in diesem Browser gespeichert.';
}

// Der Satz unter dem Filter. Reicht die Grafikkarte für den Standard nicht, steht da, was hilft:
// Auf Rechnern mit zwei Karten nimmt Chrome unter Windows von sich aus die kleine (gemessen am
// 14.12.2026), und eine Webseite kann das nicht ändern
function hintergrundHinweis(hint) {
    if (!hintergrund.tooWeak) return hintergrund.choice.typ === 'aus' ? `${hint} Wirkt, sobald du unten einen Hintergrund wählst.` : hint;
    const { karte } = hintergrund.tooWeak;
    const grund = karte ? `Aus: „${karte}" ist dafür zu schwach.` : 'Aus: Der Browser findet keine passende Grafikkarte.';
    const windows = /Windows/.test(navigator.userAgent) ? ' Hat dein Rechner noch eine stärkere? Dann in Windows unter System, Bildschirm, Grafik den Browser auf „Hohe Leistung" stellen und neu starten.' : '';
    return `${grund} Andere Filter laufen trotzdem, etwa „LiteMatte".${windows}`;
}

// Zeigt das eigene Bild und einmal je Sekunde, was die Erkennung gerade leistet
function startHintergrundBild() {
    stopHintergrundBild();
    syncHintergrundRegler();
    let zuvor = null;
    const zeigen = () => {
        const spur = local()?.getTrackPublication(Track.Source.Camera)?.track ?? null;
        if (spur !== hintergrundSpur) {
            hintergrundSpur?.detach(hintergrundBild);
            spur?.attach(hintergrundBild);
            hintergrundSpur = spur;
        }
        const info = window.__meetHintergrund;
        const stand = $('#hintergrund-stand');
        if (!hintergrund.isApplied || !info?.stufe) {
            zuvor = null;
            stand.textContent = 'Wähle oben einen Hintergrund, dann wirken Filter und Regler.';
            return;
        }
        // Die Zeit zwischen zwei Anzeigen schwankt, darum wird sie gemessen
        const jetzt = { bilder: info.bilder, zeit: performance.now() };
        const rate = zuvor && jetzt.bilder >= zuvor.bilder ? Math.round(((jetzt.bilder - zuvor.bilder) * 1000) / (jetzt.zeit - zuvor.zeit)) : null;
        zuvor = jetzt;
        stand.textContent = `Es rechnet: ${STUFEN_NAMEN[info.stufe] ?? info.stufe}${info.rechner ? ` (${info.rechner})` : ''}, ${info.bildMs} ms je Bild${rate === null ? '' : `, ${rate} Bilder je Sekunde`}`;
    };
    zeigen();
    hintergrundUhr = setInterval(zeigen, 1000);
}

function stopHintergrundBild() {
    clearInterval(hintergrundUhr);
    hintergrundUhr = null;
    hintergrundSpur?.detach(hintergrundBild);
    hintergrundSpur = null;
}

hintergrundFein.addEventListener('toggle', () => {
    if (!hintergrundFein.open || !hintergrundDialog.open) return stopHintergrundBild();
    startHintergrundBild();
    // Bild und Regler liegen unter den Kacheln, oft außerhalb des Fensters
    hintergrundFein.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
hintergrundDialog.addEventListener('close', stopHintergrundBild);
hintergrundStufe.addEventListener('change', async () => {
    // Gleich das eigene Bild zeigen, damit man sieht, was der Filter bewirkt
    if (hintergrund.choice.typ !== 'aus' || hintergrund.tooWeak) hintergrundFein.open = true;
    await hintergrund.setStage(hintergrundStufe.value);
    // War der Hintergrund aus, weil die Grafikkarte nicht reichte, ist er jetzt wieder an
    renderHintergrundGrid();
    syncHintergrund();
    syncHintergrundRegler();
});
$('#hintergrund-vorgabe').addEventListener('click', async () => {
    hintergrund.setTuning(null);
    if (hintergrund.stage !== DEFAULT_STAGE) await hintergrund.setStage(null);
    renderHintergrundGrid();
    syncHintergrund();
    syncHintergrundRegler();
});
// Die Werte samt dem, was gerade rechnet: zum Weitergeben, wenn eine gute Einstellung gefunden ist
$('#hintergrund-werte').addEventListener('click', (event) => {
    const { stufe, kurztest, bildMs, ausgesetzt } = window.__meetHintergrund ?? {};
    const text = JSON.stringify({ regler: hintergrund.tuning, wahl: hintergrund.stage, stufe, kurztest: kurztest && Math.round(kurztest), bildMs, ausgesetzt });
    copy(event.currentTarget, text, () => showHintergrundError(`Kopieren ging nicht. Die Werte: ${text}`));
});

// ─── Geräte, Hinweise, Restzeit ─────────────────────────────────────────────

// Das Gerätefenster öffnen. Die Messung des Mikrofons beginnt noch im Klick (siehe startMeter)
$('#toggle-settings').addEventListener('click', async () => {
    if (settingsDialog.open) return;
    startMeter();
    await fillDeviceSelects();
    // Ein zweiter Klick, während die Geräteliste lädt, würde das Fenster doppelt öffnen
    if (settingsDialog.open || !room) return stopMeter();
    settingsDialog.showModal();
});
$('#settings-close').addEventListener('click', () => settingsDialog.close());
settingsDialog.addEventListener('close', stopMeter);

// Füllt die Auswahllisten mit Mikrofon, Kamera und Lautsprecher. Namen zeigen die
// Browser erst, nachdem der Zugriff erlaubt wurde. Findet der Browser kein Gerät (je
// nach Handy üblich bei Lautsprechern), steht „Automatisch" da (devices.js).
async function fillDeviceSelects() {
    const current = room;
    if (!current) return;
    const canChooseSpeaker = 'setSinkId' in HTMLMediaElement.prototype;
    speakerField.hidden = !canChooseSpeaker;

    for (const [kind, select] of DEVICE_FIELDS) {
        if (kind === 'audiooutput' && !canChooseSpeaker) continue;
        const devices = await Room.getLocalDevices(kind, false).catch(() => []);
        if (room !== current) return;
        const { options, selected } = deviceOptions(devices, room.getActiveDevice(kind));
        select.replaceChildren(...options.map((option) => new Option(option.label, option.value)));
        select.value = selected;
    }
}

for (const [kind, select] of DEVICE_FIELDS) {
    select.addEventListener('change', async () => {
        try {
            await room?.switchActiveDevice(kind, select.value);
        } catch {
            // Gerät lässt sich nicht wechseln
        }
    });
}

// ─── Mikrofon-Anzeige ───────────────────────────────────────────────────────
// Zeigt im Gerätefenster, ob das Mikrofon etwas aufnimmt: ein Balkenfeld und ein Satz
// dazu. Gemessen wird die Spur des Mikrofons, wie sie zum Meeting geht; level.js rechnet
// daraus die Aussteuerung.

const micBars = $('#mic-bars');
const micState = $('#mic-state');
const micEnable = $('#mic-enable');
// Zahl der Balken des Felds (in style.css: ab dem 17. gelb, ab dem 22. rot)
const MIC_BARS = 24;
const micBarElements = [];
for (let index = 0; index < MIC_BARS; index += 1) {
    const bar = document.createElement('span');
    bar.setAttribute('aria-hidden', 'true');
    micBars.append(bar);
    micBarElements.push(bar);
}
const MIC_TEXTS = {
    laut: 'Das Mikrofon nimmt etwas auf.',
    still: 'Das Mikrofon ist still. Sprich einmal, um die Anzeige zu sehen.',
    aus: 'Das Mikrofon ist ausgeschaltet.',
    kein: 'Kein Mikrofon in Gebrauch. Bitte die Freigabe im Browser prüfen.',
};
const levelMeter = createLevelMeter();

// Die Messung (Web Audio): ein Analyse-Knoten an der Spur des Mikrofons
let meterContext = null;
let meterSource = null;
let meterTrack = null;
let meterAnalyser = null;
let meterSamples = null;
let meterTimer = null;
// Das Mikrofon war aus oder fehlte: Die nächste Messung beginnt ohne alte Werte
let meterIdle = false;

function stopMeter() {
    clearInterval(meterTimer);
    meterTimer = null;
}

// Setzt Satz, Zähler und Balken des Felds. Der Satz wechselt nur, wenn ein anderer
// fällig ist: Ein Vorlesegerät soll ihn nicht bei jeder Messung erneut ansagen
function setMicState(text, { share = 0, loud = false, enable = false, valuetext = loud ? 'nimmt auf' : 'still' } = {}) {
    if (micState.textContent !== text) micState.textContent = text;
    micEnable.hidden = !enable;
    micBars.setAttribute('aria-valuenow', String(Math.round(share * 100)));
    micBars.setAttribute('aria-valuetext', valuetext);
    const lit = Math.round(share * MIC_BARS);
    micBarElements.forEach((bar, index) => bar.classList.toggle('lit', index < lit));
}

function meterTick() {
    const publication = local()?.getTrackPublication(Track.Source.Microphone);
    const track = publication && !publication.isMuted ? publication.track : null;
    const streamTrack = track?.mediaStreamTrack;
    if (!streamTrack || streamTrack.readyState !== 'live') {
        // Stumm geschaltet oder gar kein Mikrofon: Da läuft nichts, was zu messen wäre
        meterIdle = true;
        return publication?.isMuted
            ? setMicState(MIC_TEXTS.aus, { enable: true, valuetext: 'ausgeschaltet' })
            : setMicState(MIC_TEXTS.kein, { valuetext: 'kein Mikrofon' });
    }
    if (meterIdle) {
        meterIdle = false;
        levelMeter.reset();
    }
    if (streamTrack !== meterTrack) {
        // Ein anderes Mikrofon oder eine neue Spur (etwa nach „Erneut versuchen")
        try {
            meterSource?.disconnect();
            meterSource = meterContext.createMediaStreamSource(new MediaStream([streamTrack]));
            meterAnalyser = meterContext.createAnalyser();
            meterAnalyser.fftSize = 1024;
            meterSamples = new Float32Array(meterAnalyser.fftSize);
            meterSource.connect(meterAnalyser);
            meterTrack = streamTrack;
        } catch {
            meterContext = null;
        }
    }
    if (!meterContext) return setMicState('Die Anzeige ist in diesem Browser nicht möglich.', { valuetext: 'unbekannt' });
    meterAnalyser.getFloatTimeDomainData(meterSamples);
    const { peak, loud } = levelMeter.push(decibels(meterSamples));
    setMicState(loud ? MIC_TEXTS.laut : MIC_TEXTS.still, { share: meterShare(peak), loud });
}

// Beginnt die Messung für das öffnende Gerätefenster. Der Klang-Kontext entsteht noch im
// Klick: Manche Browser starten ihn sonst nicht
function startMeter() {
    levelMeter.reset();
    meterIdle = true;
    if (!meterContext) {
        try {
            meterContext = new (window.AudioContext || window.webkitAudioContext)();
        } catch {
            meterContext = null;
        }
    }
    meterContext?.resume?.().catch(() => {});
    stopMeter();
    meterTimer = setInterval(meterTick, 100);
    meterTick();
}

micEnable.addEventListener('click', () => controls.mic.click());

// Wozu ein Hinweis-Balken gehört: hideBanner mit Angabe nimmt nur den Balken dieser
// Sache weg, nicht einen, der inzwischen etwas anderes meldet
const BANNER_DEVICES = 'geraete';
const BANNER_CONNECTION = 'verbindung';
const BANNER_AUDIO = 'ton';
const BANNER_NOTICE = 'hinweis';
const BANNER_HINTERGRUND = 'hintergrund';
const BANNER_CAMERA = 'kamera';

function showBanner(text, action = null, kind = '') {
    bannerEl.replaceChildren();
    bannerEl.dataset.kind = kind;
    const label = document.createElement('span');
    label.textContent = text;
    bannerEl.append(label);
    if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-secondary btn-small';
        button.textContent = action.label;
        button.addEventListener('click', action.onClick);
        bannerEl.append(button);
    }
    bannerEl.hidden = false;
}

// Ohne Angabe verschwindet jeder Balken, mit Angabe nur der dieser Sache
function hideBanner(kind = '') {
    if (kind && bannerEl.dataset.kind !== kind) return;
    bannerEl.hidden = true;
    bannerEl.replaceChildren();
}

// Ein Balken, der nach einer Weile von selbst verschwindet. Zeigte die Stelle inzwischen
// etwas anderes, bleibt das stehen: Der Balken gehört dann nicht mehr dieser Sache
let noticeTimer = null;
function showNotice(text, ms = 5000) {
    showBanner(text, null, BANNER_NOTICE);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => hideBanner(BANNER_NOTICE), ms);
}

// kind: wozu der Hinweis gehört (etwa 'ende'), damit ein anderer Vorgang ihn gezielt
// wegnehmen kann
function showOverlay({ title, text = '', busy = false, actions = [], kind = '' }) {
    // Ein Hinweis über allem macht die Rückfrage vor dem Verlassen gegenstandslos
    if (leaveDialog.open) leaveDialog.close();
    overlayEl.dataset.kind = kind;
    $('#overlay-title').textContent = title;
    $('#overlay-text').textContent = text;
    $('#overlay-spinner').hidden = !busy;
    const container = $('#overlay-actions');
    container.replaceChildren();
    for (const action of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `btn ${action.primary ? 'btn-primary' : 'btn-secondary'}`;
        button.textContent = action.label;
        button.addEventListener('click', action.onClick);
        container.append(button);
    }
    overlayEl.hidden = false;
    // Der Fokus liegt sonst weiter auf einem Bedienelement hinter dem Hinweis. Die
    // Überschrift ist ein neutraler Platz: Tab führt weiter zu den Schaltflächen
    $('#overlay-title').focus();
}

function hideOverlay() {
    overlayEl.hidden = true;
    overlayEl.dataset.kind = '';
    $('#overlay-actions').replaceChildren();
}

// Das Ende des Meetings steht im Raum selbst (seine Metadaten): Die Verwaltung kann den
// Zeitraum ändern, etwa ein laufendes Meeting verlängern. Die Seite liest ihn beim
// Betreten und bei jeder Änderung (RoomMetadataChanged)
function applyRoomEnd(metadata) {
    let endsAt;
    try {
        endsAt = Date.parse(JSON.parse(metadata || '{}')?.endsAt);
    } catch {
        // Nicht lesbar: Das Ende vom Beitritt gilt weiter
        return;
    }
    if (!Number.isFinite(endsAt) || endsAt === Date.parse(meeting.endsAt)) return;

    meeting.endsAt = new Date(endsAt).toISOString();
    updateClock();
}

// Die Zeit in der Kopfzeile. Drei Teile, weil am Handy nur der letzte davon Platz hat
// (style.css blendet die beiden anderen aus)
function updateClock() {
    if (!meeting) return;
    // Ein permanentes Meeting hat kein Ende
    if (!meeting.endsAt) {
        $('.time-clock', roomTime).textContent = '';
        $('.time-left', roomTime).textContent = 'Permanentes Meeting';
        $('.time-until', roomTime).textContent = 'permanent';
        roomTime.classList.remove('urgent');
        roomTime.title = 'Dieses Meeting läuft nicht ab';
        return;
    }
    const remaining = Date.parse(meeting.endsAt) - Date.now();
    // Nach dem geplanten Ende läuft das Meeting weiter, solange noch jemand drin ist
    if (remaining <= 0) {
        $('.time-clock', roomTime).textContent = `${formatClock(meeting.endsAt)} Uhr · `;
        $('.time-left', roomTime).textContent = 'läuft weiter';
        $('.time-until', roomTime).textContent = 'läuft weiter';
        roomTime.classList.remove('urgent');
        roomTime.title = 'Die geplante Zeit ist um. Das Meeting läuft weiter, solange noch jemand drin ist';
        return;
    }
    $('.time-clock', roomTime).textContent = `${formatClock(meeting.endsAt)} Uhr · `;
    $('.time-left', roomTime).textContent = `noch ${formatRemaining(remaining)}`;
    $('.time-until', roomTime).textContent = `bis ${formatClock(meeting.endsAt)}`;
    roomTime.classList.toggle('urgent', remaining <= URGENT_MS);
    roomTime.title = `Das Meeting ist bis ${formatDateTime(meeting.endsAt)} geplant`;
}

// ─── Verbindungsqualität ────────────────────────────────────────────────────
// Antwortzeit in Millisekunden und Farbe in der Kopfzeile. Gemessen wird die Leitung
// für Ton und Bild; die Bewertung steht in connection.js.

const connection = createConnectionMonitor({ onChange: renderConnection });
renderConnection(connection.current);

function renderConnection(view) {
    connectionEl.dataset.state = view.state;
    connectionEl.dataset.level = view.level;
    connectionEl.dataset.rtt = view.rttMs ?? '';
    connectionEl.dataset.loss = view.lossPercent ?? '';
    connectionEl.dataset.source = view.source ?? '';
    connectionValue.textContent = view.rttMs === null ? '–' : `${view.rttMs} ms`;
    connectionEl.title = view.text;
    connectionEl.setAttribute('aria-label', view.text);
}

async function sampleConnection() {
    const current = room;
    // Getrennt oder beim Wiederverbinden: rot, ohne Zahl
    if (!current || current.state !== 'connected') return connection.offline();
    // Im Ruhezustand des Geräts steht auch diese Messung still: Die Lücke fällt hier auf
    const chatStale = forgetStaleChat();
    chatSeenAt = Date.now();
    if (chatStale) syncChatHistory(current);

    const report = await connectionStats().catch(() => null);
    if (room !== current) return;
    if (report) {
        // Der Statistikbericht einer eigenen Spur beschreibt die Leitung zum Server
        const stats = readMediaStats(report, lastStats);
        if (!stats) return;
        lastStats = stats;
        return connection.sample({ ...stats, quality: local()?.connectionQuality, source: 'medien' });
    }

    // Weder eigene noch fremde Spuren (etwa allein im Raum mit ausgeschalteter Kamera):
    // die Antwortzeit der eigenen Webseite als Näherung
    const rttMs = await pingHealth();
    if (room !== current) return;
    connection.sample({ rttMs, source: 'webseite' });
}

// Der Statistikbericht des Browsers für die Verbindung: von einer eigenen Spur, die
// gerade sendet, sonst vom Empfang einer fremden
async function connectionStats() {
    const sending = [...(local()?.trackPublications.values() ?? [])].filter(
        (publication) => !publication.isMuted && publication.track?.mediaStreamTrack?.readyState === 'live',
    );
    const receiving = [...room.remoteParticipants.values()].flatMap((participant) => [...participant.trackPublications.values()]);
    for (const publication of [...sending, ...receiving]) {
        const report = await publication.track?.getRTCStatsReport?.().catch(() => null);
        if (report?.size) return report;
    }
    return null;
}

// Antwortzeit der eigenen Webseite in Millisekunden; null, wenn sie nicht antwortet
async function pingHealth() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const started = performance.now();
    try {
        const response = await fetch('/api/health', { cache: 'no-store', signal: controller.signal });
        return response.ok ? performance.now() - started : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// Erst jetzt reagiert „Teilnehmen" (die Schaltfläche kommt gesperrt, index.html). Vorher
// hätte ein Klick oder ein Druck auf Enter das Formular auf die alte Art abgeschickt: Die
// Seite lud sich neu, und auf langsamer Leitung begann der Download dieses Programms von
// vorn. Am 13.12.2026 kam jemand über ein VPN so nie hinein
joinButton.disabled = false;
$('#loading-hint')?.remove();
