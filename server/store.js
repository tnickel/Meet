import fs from 'node:fs';
import path from 'node:path';

// Speichert die Meetings in einer JSON-Datei. Für eine Handvoll Meetings pro Tag
// reicht das aus und erspart eine Datenbank auf dem Server. In derselben Datei stehen
// die Einstellungen der Verwaltung (etwa die Sirene, siehe settings/updateSettings).
export class MeetingStore {
    constructor(filePath) {
        this.filePath = filePath;
        this.meetings = new Map();
        this.settings = {};
    }

    load() {
        try {
            const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            if (parsed && Array.isArray(parsed.meetings)) {
                for (const meeting of parsed.meetings) {
                    if (meeting && typeof meeting.code === 'string') {
                        this.meetings.set(meeting.code, meeting);
                    }
                }
            }
            if (parsed && parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
                this.settings = parsed.settings;
            }
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
        return this;
    }

    all() {
        return [...this.meetings.values()].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    }

    get(code) {
        return this.meetings.get(code);
    }

    add(meeting) {
        this.meetings.set(meeting.code, meeting);
        this.save();
        return meeting;
    }

    // changes: was anders werden soll. Ein Wert undefined nimmt das Feld weg
    update(code, changes) {
        // Ohne diese Prüfung würde eine unbekannte Zahl einen Datensatz nur aus den
        // Änderungen anlegen
        if (!this.meetings.has(code)) throw new Error(`Meeting ${code} nicht gefunden.`);
        const meeting = { ...this.meetings.get(code) };
        for (const [key, value] of Object.entries(changes)) {
            if (value === undefined) delete meeting[key];
            else meeting[key] = value;
        }
        this.meetings.set(code, meeting);
        this.save();
        return meeting;
    }

    // Eine Gruppe der Einstellungen, etwa getSetting('siren'). Fehlt sie, ein leeres Objekt
    getSetting(name) {
        return { ...(this.settings[name] || {}) };
    }

    // Ersetzt eine Gruppe der Einstellungen und schreibt die Datei
    setSetting(name, value) {
        this.settings = { ...this.settings, [name]: { ...value } };
        this.save();
        return this.getSetting(name);
    }

    remove(code) {
        this.meetings.delete(code);
        this.save();
    }

    // Erst in eine temporäre Datei schreiben, dann umbenennen: so bleibt die Datei
    // auch bei einem Absturz mittendrin vollständig.
    save() {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const tempFile = `${this.filePath}.${process.pid}.tmp`;
        const content = JSON.stringify({ version: 1, meetings: this.all(), settings: this.settings }, null, 2);
        fs.writeFileSync(tempFile, content, { mode: 0o600 });
        fs.renameSync(tempFile, this.filePath);
    }
}
