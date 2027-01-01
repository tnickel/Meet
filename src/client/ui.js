export const $ = (selector, root = document) => root.querySelector(selector);

const ICON_PATHS = {
    close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
    mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>',
    micOff:
        '<path d="M9 9v3a3 3 0 0 0 5.1 2.1"/><path d="M15 9.3V6a3 3 0 0 0-5.1-2.1"/><path d="M5 11a7 7 0 0 0 11.6 5.3"/><path d="M8.7 15.4A7 7 0 0 0 19 11"/><path d="M12 18v3"/><path d="M3 3l18 18"/>',
    camera:
        '<path d="M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M16 10l5-3v10l-5-3z"/>',
    cameraOff:
        '<path d="M10 5h4a2 2 0 0 1 2 2v3"/><path d="M16 12v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2"/><path d="M16 10l5-3v9"/><path d="M3 3l18 18"/>',
    screen: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H7l-4 3V11.5a8.5 8.5 0 0 1 8.5-8.5h1a8.5 8.5 0 0 1 8.5 8.5z"/>',
    leave: '<path d="M8.5 3.5h-2A2.5 2.5 0 0 0 4 6.5C4 14.5 9.5 20 17.5 20a2.5 2.5 0 0 0 3-2.5v-2l-4.2-1.6-1.7 1.7a11.5 11.5 0 0 1-6.2-6.2l1.7-1.7z"/>',
    settings:
        '<path d="M4 6h8"/><path d="M18 6h2"/><circle cx="15" cy="6" r="2.5"/><path d="M4 12h2"/><path d="M12 12h8"/><circle cx="9" cy="12" r="2.5"/><path d="M4 18h10"/><path d="M20 18h0"/><circle cx="17" cy="18" r="2.5"/>',
    hintergrund:
        '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-4.3-4.3a1 1 0 0 0-1.4 0L6 21"/>',
    hintergrundAus:
        '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-4.3-4.3a1 1 0 0 0-1.4 0L6 21"/><path d="M3 3l18 18"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
    logout: '<path d="M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3"/><path d="M15 8l4 4-4 4"/><path d="M19 12H10"/>',
    // Etwas öffnet sich in einem neuen Tab: ein Fenster mit Pfeil nach außen
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9.5 9.5"/><path d="M19 13.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5.5"/>',
    volume: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M17 9a4 4 0 0 1 0 6"/>',
    // Vollbild des geteilten Bilds: vier Ecken, nach außen oder nach innen
    expand: '<path d="M4 9V5a1 1 0 0 1 1-1h4"/><path d="M15 4h4a1 1 0 0 1 1 1v4"/><path d="M20 15v4a1 1 0 0 1-1 1h-4"/><path d="M9 20H5a1 1 0 0 1-1-1v-4"/>',
    collapse: '<path d="M9 4v4a1 1 0 0 1-1 1H4"/><path d="M20 9h-4a1 1 0 0 1-1-1V4"/><path d="M15 20v-4a1 1 0 0 1 1-1h4"/><path d="M4 15h4a1 1 0 0 1 1 1v4"/>',
    users:
        '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/><path d="M18 13.7a6.5 6.5 0 0 1 3.5 6.3"/>',
    // Empfangsstärke: vier Balken von kurz nach lang. Welche leuchten, sagt style.css
    signal:
        '<rect class="signal-bar signal-bar-1" x="3" y="14" width="3.5" height="7" rx="1"/><rect class="signal-bar signal-bar-2" x="8.5" y="10" width="3.5" height="11" rx="1"/><rect class="signal-bar signal-bar-3" x="14" y="6" width="3.5" height="15" rx="1"/><rect class="signal-bar signal-bar-4" x="19.5" y="2" width="3.5" height="19" rx="1"/>',
};

// Liefert ein Inline-SVG (Linien-Icon, 24×24) für Schaltflächen und Zustände
export function icon(name) {
    const paths = ICON_PATHS[name];
    if (!paths) return '';
    const attributes =
        'class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
    return `<svg ${attributes}>${paths}</svg>`;
}

const clockFormat = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });

// "15:05"
export const formatClock = (date) => clockFormat.format(new Date(date));

// "So., 13.12., 15:05 Uhr"
export const formatDateTime = (date) => {
    const value = new Date(date);
    return `${dayFormat.format(value)}, ${clockFormat.format(value)} Uhr`;
};

// Die Uhrzeit einer Chatnachricht: heute nur "15:05 Uhr", sonst mit Tag
export const formatChatTime = (at, now = new Date()) =>
    new Date(at).toDateString() === new Date(now).toDateString() ? `${formatClock(at)} Uhr` : formatDateTime(at);

// "1 h 05 min" | "42 min" | "unter 1 min"
export function formatRemaining(milliseconds) {
    if (milliseconds < 60_000) return 'unter 1 min';
    const minutes = Math.round(milliseconds / 60_000);
    const hours = Math.floor(minutes / 60);
    const rest = String(minutes % 60).padStart(2, '0');
    return hours > 0 ? `${hours} h ${rest} min` : `${minutes} min`;
}

// Wert für <input type="datetime-local"> in der Ortszeit des Browsers
export function toLocalInputValue(date) {
    const pad = (number) => String(number).padStart(2, '0');
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Merkt sich den Namen im Browser, damit er beim nächsten Mal schon drinsteht
export function readStoredName() {
    try {
        return localStorage.getItem('meet:name') || '';
    } catch {
        return '';
    }
}

export function storeName(name) {
    try {
        localStorage.setItem('meet:name', name);
    } catch {
        // Speichern nicht erlaubt
    }
}
