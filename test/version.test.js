import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { BUILD, VERSION, readBuildStamp, versionText } from '../server/version.js';
import packageInfo from '../package.json' with { type: 'json' };

// Schreibt eine Datei mit dem Stand nach build.json-Art in einen eigenen Ordner und gibt
// ihren Pfad zurück; der Ordner wird am Ende wieder entfernt
function stampFile(t, content) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-version-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'build.json');
    fs.writeFileSync(file, content);
    return file;
}

describe('Version und Stand', () => {
    it('die Versionsnummer kommt aus package.json und besteht aus drei Zifferngruppen', () => {
        assert.equal(VERSION, packageInfo.version);
        assert.match(VERSION, /^\d+\.\d+\.\d+$/);
    });

    it('ein eingesetzter Commit steht als sieben Zeichen im Text', (t) => {
        const file = stampFile(t, JSON.stringify({ commit: '0123456789abcdef0123456789abcdef01234567', date: '2026-12-13T21:00:00+01:00' }));
        assert.equal(readBuildStamp(file), '0123456');
        assert.equal(versionText(readBuildStamp(file)), `${VERSION} (Stand 0123456)`);
    });

    it('der Platzhalter aus dem Quelltext, wirre Angaben und eine fehlende Datei gelten als kein Stand', (t) => {
        for (const content of [
            JSON.stringify({ commit: '$Format:%H$', date: '$Format:%cI$' }),
            JSON.stringify({ commit: 'abc' }),
            JSON.stringify({ commit: 42 }),
            JSON.stringify({}),
            'kein JSON',
            '',
        ]) {
            assert.equal(readBuildStamp(stampFile(t, content)), '', content);
        }
        assert.equal(readBuildStamp(path.join(os.tmpdir(), 'meet-version-fehlt', 'build.json')), '');
    });

    it('im Quelltext ist kein Stand eingesetzt: Den schreibt erst das Schnüren mit git archive', () => {
        assert.equal(BUILD, '');
        assert.equal(versionText(), VERSION);
    });
});
