// Ausgaben des Servers, eine Zeile je Meldung, mit Zeitstempel und Ebene:
//   2026-12-13T15:04:05.123+01:00 INFO    Meet läuft auf http://localhost:3005
//   2026-12-13T15:04:09.456+01:00 WARNUNG Beitritt abgelehnt: …
//   2026-12-13T15:04:12.789+01:00 FEHLER  Unerwarteter Fehler: TypeError: …
//       at …
// Unter Docker sammelt `docker compose logs` diese Zeilen.

const pad = (value, length = 2) => String(value).padStart(length, '0');

// Zeit in der Ortszeit des Servers, millisekundengenau: 2026-12-13T15:04:05.123+01:00
export function formatTimestamp(date) {
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
        `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}` +
        zone
    );
}

// Ein Wert als Text. Fehler stehen in der ersten Zeile nur mit Art und Meldung,
// ihr Stackverlauf folgt darunter.
const render = (value) => {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && value !== null) {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
};

// Die Aufrufstellen eines Fehlers (alles vor der ersten „at“-Zeile ist die Meldung)
const frames = (error) => {
    const lines = (error.stack || '').split('\n');
    const first = lines.findIndex((line) => line.trimStart().startsWith('at '));
    return first === -1 ? '' : lines.slice(first).map((line) => `    ${line.trim()}`).join('\n');
};

export function formatLogEntry(level, args, date = new Date()) {
    const head = `${formatTimestamp(date)} ${level.padEnd(7)} ${args.map(render).join(' ')}`;
    const stacks = args
        .filter((value) => value instanceof Error)
        .map(frames)
        .filter(Boolean)
        .map((stack) => `\n${stack}`)
        .join('');
    return head + stacks;
}

export function createLogger({ stdout = process.stdout, stderr = process.stderr, now = () => new Date() } = {}) {
    const write = (stream, level, args) => stream.write(formatLogEntry(level, args, now()) + '\n');
    return {
        info: (...args) => write(stdout, 'INFO', args),
        warn: (...args) => write(stderr, 'WARNUNG', args),
        error: (...args) => write(stderr, 'FEHLER', args),
    };
}

// Für den Fall, dass der Prozess gleich endet: blockierend schreiben, sonst ginge die
// Meldung verloren. Aufruf mit fs.writeSync.bind(fs, 2) (Standardfehlerausgabe).
export function writeUrgent(write, level, args) {
    write(`${formatLogEntry(level, args)}\n`);
}
