// Der Bildschirm-Test: Alles, was eine Person im Browser tut, in echt mit einem
// unsichtbaren Chrome und einem eigenen Testserver. Aufruf: npm run test:e2e
//
//   test/e2e/umgebung.mjs   eigener LiveKit-Testserver und eigene App-Daten
//   test/e2e/browser.mjs    unsichtbare Browser, gesteuert über die Debug-Schnittstelle
//   test/e2e/helfer.mjs     Personen lassen den Raum betreten, Zustände lesen
//   test/e2e/einstieg.mjs, raum.mjs, hintergrund.mjs, verbindung.mjs, stufen.mjs, verwaltung.mjs, layout.mjs
//                           die einzelnen Prüfungen
//
// Mit `--bilder` entstehen stattdessen die Bilder für doc/ANLEITUNG.md (bilder.mjs).
// Mit `--nur=Hintergrund` läuft nur die Gruppe, in deren Name das Wort steckt. Dann
// entfällt die Prüfung des Server-Protokolls, denn die braucht alle Gruppen.

import fs from 'node:fs';
import path from 'node:path';
import { endBrowsers, endStartedBrowsers, leftoverBrowsers, profileDirs, removeProfiles, sleep } from './browser.mjs';
import { HARMLESS, Troupe, createChecks } from './helfer.mjs';
import { startEnvironment, busyPorts } from './umgebung.mjs';
import { PICTURE_ENV, PICTURE_PAGE, takePictures } from './bilder.mjs';
import { run as einstieg, title as einstiegTitle } from './einstieg.mjs';
import { run as raum, title as raumTitle } from './raum.mjs';
import { run as hintergrund, title as hintergrundTitle } from './hintergrund.mjs';
import { run as verbindung, title as verbindungTitle } from './verbindung.mjs';
import { run as stufen, title as stufenTitle } from './stufen.mjs';
import { run as verwaltung, title as verwaltungTitle } from './verwaltung.mjs';
import { run as layout, title as layoutTitle } from './layout.mjs';

const suites = [
    [einstiegTitle, einstieg],
    [raumTitle, raum],
    [hintergrundTitle, hintergrund],
    [verbindungTitle, verbindung],
    [stufenTitle, stufen],
    [verwaltungTitle, verwaltung],
    [layoutTitle, layout],
];

const only = (process.argv.find((arg) => arg.startsWith('--nur=')) ?? '').slice('--nur='.length).trim().toLowerCase();
const chosen = only ? suites.filter(([title]) => title.toLowerCase().includes(only)) : suites;
if (only && chosen.length === 0) {
    console.error(`Keine Gruppe passt zu „${only}". Vorhanden: ${suites.map(([title]) => title).join(', ')}`);
    process.exit(2);
}

const pictures = process.argv.includes('--bilder');

// Ein Fehler außerhalb der Prüfgruppen beendet den Lauf geordnet mit Fehlercode statt
// einfach stehenzubleiben (dabei räumen die exit-Hooks in browser.mjs und umgebung.mjs auf)
process.on('uncaughtException', (error) => {
    console.error('\nDer Testlauf stürzte ab:', error.stack || error);
    process.exit(1);
});
process.on('unhandledRejection', (reason) => {
    console.error('\nNicht verarbeiteter Fehler im Test:', reason?.stack || reason);
    process.exit(1);
});

// Läuft schon ein anderer Bildschirm-Test, ist hier Schluss, bevor irgendetwas angefasst
// wird: Seine Chrome-Fenster tragen dasselbe Merkmal wie Reste eines abgebrochenen Laufs,
// das Aufräumen unten würde sie beenden. (Am 13.12.2026 geschehen: ein versehentlich
// gestarteter zweiter Lauf nahm dem ersten alle Fenster.)
const busy = await busyPorts(pictures ? PICTURE_ENV.appPort : undefined);
if (busy.length) {
    console.error(`Der Bildschirm-Test läuft schon (Port ${busy.join(', ')} belegt). Dieser Lauf endet hier, ohne etwas anzufassen.`);
    process.exit(2);
}

// Reste eines abgebrochenen Laufs: unsichtbare Browser und ihre Profilordner. Erkannt
// werden die Browser allein am Profilmerkmal, nie am Namen chrome.exe: der eigene
// Browser des Nutzers läuft vielleicht. Ohne Reste kostet das nichts.
if (profileDirs().length) {
    const stale = leftoverBrowsers();
    if (stale.length) {
        console.log(`${stale.length} Browser-Prozesse eines abgebrochenen Laufs werden beendet.`);
        await endBrowsers(stale);
        await sleep(800);
    }
    removeProfiles();
}

const started = Date.now();
const checks = createChecks();
const env = await startEnvironment(pictures ? PICTURE_ENV : {});
const t = new Troupe(env, pictures ? PICTURE_PAGE : {});
let failed = false;

// Nichts darf hängen bleiben: nach 20 Minuten ist Schluss
setTimeout(() => {
    console.error('\nAbbruch: Der Test lief länger als 20 Minuten.');
    process.exit(3);
}, 20 * 60_000).unref();

try {
    if (pictures) {
        await takePictures({ env, t, check: checks.check });
    } else {
        for (const [title, suite] of chosen) {
            checks.group(title);
            // Meldungen der Tabs merken sich, in welcher Gruppe sie auftraten
            t.group = title;
            try {
                await suite({ env, t, check: checks.check });
            } catch (error) {
                checks.check(`${title}: Die Prüfungen brachen ab`, false, error.message);
            }
            await t.closeAll();
        }

        // ─── Protokoll des Servers (nur im ganzen Lauf) ───
        if (!only) {
            checks.group('Protokoll des Servers');
            const log = env.logText();
            const heads = log.split('\n').filter((line) => line && !line.startsWith('    '));
            // Die Ebene ist auf sieben Zeichen rechts aufgefüllt: INFO und FEHLER haben
            // mehr Leerzeichen nach sich als WARNUNG
            const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2}) (?:INFO|WARNUNG|FEHLER) +\S/;
            checks.check('jede Zeile trägt Zeitstempel und Ebene', heads.length > 10 && heads.every((line) => stamp.test(line)), heads.filter((line) => !stamp.test(line)).slice(0, 2).join(' | '));
            for (const [name, pattern] of [
                ['Beitritt mit Zahl und Adresse', /INFO    Beitritt \d{6} von /],
                ['abgelehnter Beitritt mit Grund', /WARNUNG Beitritt abgelehnt: unbekannte Zahl/],
                ['abgelehnter Beitritt vor Beginn', /WARNUNG Beitritt abgelehnt: Das Meeting hat noch nicht begonnen/],
                ['ausgebremste Zustandsabfrage bei zu vielen verschiedenen Zahlen', /WARNUNG Zustandsabfrage ausgebremst: zu viele verschiedene Zahlen in einer Minute \(\d{6}, /],
                ['abgelehnter Beitritt in vollem Meeting', /WARNUNG Beitritt abgelehnt: Dieses Meeting ist voll/],
                ['fehlgeschlagener Beitritt, Server nicht erreichbar', /FEHLER  Beitritt \d{6} fehlgeschlagen \(LiveKit nicht erreichbar\)/],
                ['Anmeldung in der Verwaltung', /INFO    Admin angemeldet \(/],
                ['fehlgeschlagene Anmeldung', /WARNUNG Anmeldung fehlgeschlagen \(/],
                ['Wartezeit nach drei fehlgeschlagenen Anmeldungen', /WARNUNG Anmeldung für diese Adresse pausiert: Wartezeit 30 Sekunden nach 3 Fehlversuchen \(/],
                ['Meeting angelegt', /INFO    Meeting \d{6} angelegt/],
                ['Meeting beendet', /INFO    Meeting \d{6} beendet/],
            ]) {
                checks.check(`das Protokoll enthält: ${name}`, pattern.test(log));
            }
            const names = ['Anna', 'Ben', 'Cara', 'David', 'Elif', 'Felix', 'Gina', 'Hugo', 'Ida', 'Gast', 'Prüfer', 'Spät', 'Früh'];
            // Die eine Ausnahme, seit dem 13.12.2026 auf Wunsch der Verwaltung: Wer vor dem
            // Anfang eines Meetings anklopft, steht mit Namen im Protokoll
            const early = /Beitritt abgelehnt: Das Meeting hat noch nicht begonnen \(\d{6}, geplant \d{2}\.\d{2}\. um \d{2}:\d{2} Uhr, .+ versuchte es um \d{2}:\d{2} Uhr, /;
            const named = log.split('\n').filter((line) => names.some((person) => line.includes(person)) && !early.test(line));
            checks.check('das Protokoll enthält Namen nur bei Versuchen vor dem Anfang', named.length === 0, named.slice(0, 2).join(' | '));
            const waiting = log.split('\n').filter((line) => early.test(line));
            checks.check('das Protokoll sagt bei Versuchen vor dem Anfang, wer es wann versuchte und wann das Meeting beginnen soll', waiting.length >= 2, waiting[0] ?? '');
            const unexpected = heads.filter((line) => line.includes('FEHLER') && !/Beitritt \d{6} fehlgeschlagen \(LiveKit nicht erreichbar\)/.test(line));
            checks.check('keine unerwarteten Fehler im Protokoll', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
        }

        // ─── Fehlermeldungen der Seiten ───
        checks.group('Fehlermeldungen im Browser');
        const errors = t.allErrors();
        let brief = '';
        if (errors.length) {
            // Der ganze Wortlaut steht in einer Datei des Laufs, hier nur ein Überblick
            fs.writeFileSync(path.join(env.dir, 'meldungen-im-browser.json'), JSON.stringify(errors, null, 2));
            brief = ` (${errors.length} Meldungen, Wortlaut in meldungen-im-browser.json): ${errors
                .flatMap(({ name, group, errors: messages }) =>
                    messages.slice(0, 2).map((message) => `${name} (${group || 'ohne Gruppe'}): [${message.kind}] ${message.text.slice(0, 140)} um ${(message.at || '').slice(11, 23)} UTC`),
                )
                .slice(0, 4)
                .join(' | ')}`;
        }
        checks.check('keine JavaScript-Fehler, keine blockierten Inhalte in irgendeinem Tab', errors.length === 0, brief);
    }
} catch (error) {
    failed = true;
    console.error('\nDer Testlauf brach ab:', error.stack || error);
} finally {
    await t.closeAll();

    // ─── Aufräumen ───
    // Ein ordentlich geschlossener Test hinterlässt nichts auf dem Rechner. Kommt nach
    // dem Schließen noch ein Browser vor, hing er: das zählt als gescheiterter Test.
    if (!pictures) checks.group('Aufräumen');
    const stuck = await endStartedBrowsers();
    const kept = removeProfiles();
    if (!pictures) {
        checks.check('alle Test-Browser sind von selbst beendet', stuck === 0, `${stuck} Prozesse mussten gewaltsam beendet werden`);
        checks.check('keine Profilordner bleiben im Zwischenlager', kept === 0, `${kept} Ordner blieben`);
    }

    const failedChecks = checks.results.filter((result) => !result.ok);
    failed ||= failedChecks.length > 0;
    if (!pictures) {
        const verdict = failedChecks.length ? 'FEHLGESCHLAGEN' : only ? 'TEILLAUF BESTANDEN' : 'ALLES BESTANDEN';
        console.log(`\n${verdict}: ${checks.results.length - failedChecks.length} von ${checks.results.length} Prüfungen in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    }
    await env.stop({ keepDir: failed });
    if (failed) console.log(`Protokolle und Daten des Laufs: ${env.dir}`);
    process.exit(failed ? 1 : 0);
}
