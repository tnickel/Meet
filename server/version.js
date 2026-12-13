// Versionsnummer und Stand des laufenden Programms.
//
// Die Nummer steht in package.json ("version") und wird von Hand gesetzt: bei jedem
// Einspielen, das für die Nutzer etwas ändert. Der Stand ist die Nummer des Commits. Sie
// steht in build.json; im Quelltext ist dort nur der Platzhalter, eingesetzt wird sie beim
// Schnüren des Pakets mit git archive (.gitattributes, "export-subst"). So sagt das
// laufende Programm selbst, welcher Commit es ist – ohne git auf dem Server.

import fs from 'node:fs';
import packageInfo from '../package.json' with { type: 'json' };

export const VERSION = packageInfo.version;

// Liest die Kurzform des Commits (sieben Zeichen) aus einer Datei nach build.json-Art.
// Alles, was keine Commit-Nummer ist – der Platzhalter, wirre Angaben, eine fehlende Datei –,
// gilt als „kein Stand bekannt": Im Quelltext und in den Tests trifft genau das zu.
export function readBuildStamp(file = new URL('../build.json', import.meta.url)) {
    try {
        const commit = JSON.parse(fs.readFileSync(file, 'utf8')).commit;
        return typeof commit === 'string' && /^[0-9a-f]{7,40}$/.test(commit) ? commit.slice(0, 7) : '';
    } catch {
        return '';
    }
}

export const BUILD = readBuildStamp();

// „0.2.0 (Stand abc1234)"; ohne bekannten Stand nur „0.2.0"
export function versionText(build = BUILD) {
    return build ? `${VERSION} (Stand ${build})` : VERSION;
}
