import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { rootDir } from '../server/config.js';

// Erzeugt die Hintergrundbilder, die Teilnehmer auswählen können, samt Vorschaubilder:
// public/hintergruende/<name>.png (1280x720) und <name>-klein.png (192x108).
// Die Bilder sind am Rechner berechnet (Farbverläufe und weiche Lichter), es steckt
// keine fremde Grafik darin. Aufruf: npm run hintergruende

const WIDTH = 1280;
const HEIGHT = 720;
const SMALL_WIDTH = 192;
const SMALL_HEIGHT = 108;
// Breite im Maß der Höhe (16:9), damit Lichter und Sterne rund bleiben
const ASPECT = WIDTH / HEIGHT;

// ─── Farben und Formen ───────────────────────────────────────────────────────

const hex = (value) => [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const mix = (a, b, t) => a.map((channel, index) => channel + (b[index] - channel) * t);

// Weicher Übergang von 0 bei edge0 auf 1 bei edge1
const smooth = (edge0, edge1, value) => {
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
};

// Farbverlauf von oben nach unten. stops: [[Anteil der Höhe, Farbe], …] aufsteigend
const vertical = (stops, v) => {
    const index = stops.findIndex(([at]) => v <= at);
    if (index <= 0) return stops[0][1];
    const [from, colorA] = stops[index - 1];
    const [to, colorB] = stops[index];
    return mix(colorA, colorB, (v - from) / (to - from));
};

// Addiert farbiges Licht mit Stärke 0..1 hinzu
const add = (color, light, strength) => color.map((channel, index) => clamp(channel + light[index] * strength, 0, 255));

// Weiches, rundes Licht
const glow = (u, v, centerU, centerV, radius) => Math.exp(-((u - centerU) ** 2 + (v - centerV) ** 2) / (radius * radius));

// Waagerechtes Band (für Polarlichter), am Rand weich auslaufend
const band = (u, v, center, width) => {
    const distance = (v - center) / width;
    return Math.exp(-(distance * distance)) * smooth(0, 0.25, u) * smooth(ASPECT, ASPECT - 0.25, u);
};

// Abdunkeln zu den Ecken
const vignette = (color, u, v, strength) => {
    const distance = ((u - ASPECT / 2) / (ASPECT / 2)) ** 2 * 0.6 + ((v - 0.5) / 0.5) ** 2 * 0.4;
    return color.map((channel) => channel * (1 - strength * distance));
};

// Bestimmbare Zufallszahlen, damit die Bilder bei jedem Aufruf gleich ausfallen
const random = (seed) => {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
};

// Sterne: in jedem Feld der Größe CELL steht nach dem Zufall einer
const CELL = 0.07;
const star = (u, v) => {
    const column = Math.floor(u / CELL);
    const row = Math.floor(v / CELL);
    const chance = random(column * 7919 + row * 104729 + 17);
    if (chance() > 0.3) return 0;
    const starU = (column + 0.2 + chance() * 0.6) * CELL;
    const starV = (row + 0.2 + chance() * 0.6) * CELL;
    const size = 0.004 + chance() * 0.009;
    return smooth(size, 0, Math.hypot(u - starU, v - starV)) * (0.35 + chance() * 0.65);
};

// Lichtpunkte im Wald
const forestRandom = random(20261213);
const forestLights = Array.from({ length: 18 }, () => ({
    u: forestRandom() * ASPECT,
    v: forestRandom(),
    radius: 0.05 + forestRandom() * 0.12,
    color: forestRandom() > 0.5 ? hex('#d9f9a6') : hex('#fff3b0'),
    strength: 0.08 + forestRandom() * 0.12,
}));

const scenes = {
    studio: (u, v) => {
        let color = vertical(
            [
                [0, hex('#f3eee5')],
                [0.55, hex('#d2cabd')],
                [1, hex('#a09688')],
            ],
            v,
        );
        color = add(color, hex('#fff8ea'), 0.25 * glow(u, v, 0.5, -0.1, 1.0));
        return vignette(color, u, v, 0.34);
    },
    polarlicht: (u, v) => {
        let color = vertical(
            [
                [0, hex('#04070e')],
                [0.55, hex('#0b1c31')],
                [1, hex('#04080f')],
            ],
            v,
        );
        color = add(color, hex('#34e09a'), 0.85 * band(u, v, 0.4 + 0.09 * Math.sin(u * 3.3 + 0.4), 0.08) * (0.55 + 0.45 * Math.sin(u * 2.1 + 1.3)));
        color = add(color, hex('#8a63ff'), 0.6 * band(u, v, 0.58 + 0.07 * Math.sin(u * 2.7 + 2.1), 0.1));
        return add(color, hex('#ffffff'), star(u, v) * (1 - v * 0.7));
    },
    sonnenuntergang: (u, v) => {
        const color = vertical(
            [
                [0, hex('#2c2a6e')],
                [0.4, hex('#8f4092')],
                [0.65, hex('#e6607f')],
                [0.84, hex('#ff9462')],
                [1, hex('#ffca76')],
            ],
            v,
        );
        return add(color, hex('#fff1c4'), 0.5 * glow(u, v, 0.9, 1.0, 0.42));
    },
    ozean: (u, v) => {
        const color = vertical(
            [
                [0, hex('#93e2f8')],
                [0.35, hex('#1a96d0')],
                [0.7, hex('#0b5090')],
                [1, hex('#062650')],
            ],
            v,
        );
        const wave = Math.sin(u * 7 + v * 13 + 1.6 * Math.sin(u * 2.4));
        return add(color, hex('#eafcff'), 0.2 * smooth(0.9, 1, wave) * smooth(0.05, 0.3, v));
    },
    wald: (u, v) => {
        let color = vertical(
            [
                [0, hex('#5bb671')],
                [0.55, hex('#1e6b3d')],
                [1, hex('#0a3521')],
            ],
            v,
        );
        for (const light of forestLights) {
            const distance = Math.hypot(u - light.u, v - light.v);
            color = add(color, light.color, light.strength * smooth(light.radius, light.radius * 0.5, distance));
        }
        return color;
    },
    weltraum: (u, v) => {
        let color = vertical(
            [
                [0, hex('#0e1133')],
                [1, hex('#03040c')],
            ],
            v,
        );
        color = add(color, hex('#7a45e0'), 0.38 * glow(u, v, 0.45, 0.6, 0.55));
        color = add(color, hex('#2286d8'), 0.26 * glow(u, v, 1.25, 0.3, 0.45));
        return add(color, hex('#ffffff'), star(u, v));
    },
};

// ─── PNG ─────────────────────────────────────────────────────────────────────

const crcTable = Array.from({ length: 256 }, (_, n) => {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value;
});
const crc32 = (buffer) => {
    let value = 0xffffffff;
    for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const kind = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([kind, data])));
    return Buffer.concat([length, kind, data, crc]);
};

// Speichert RGB-Pixel (3 Byte je Pixel, zeilenweise) als PNG
const encodePng = (width, height, pixels) => {
    const stride = width * 3;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y += 1) {
        // Jede Zeile beginnt mit der Filterart 0 (unverändert)
        raw[y * (stride + 1)] = 0;
        pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8; // 8 Bit je Kanal
    header[9] = 2; // Echtfarben
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
};

// Rauschtöne gegen Bandartefakte in dunklen Verläufen (geordnetes Raster)
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

const render = (scene, width, height) => {
    const pixels = Buffer.alloc(width * height * 3);
    const samples = width === SMALL_WIDTH ? 1 : 2;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            let red = 0;
            let green = 0;
            let blue = 0;
            // Mehrere Messpunkte je Pixel, damit Sterne und Lichter weiche Ränder bekommen
            for (let sy = 0; sy < samples; sy += 1) {
                for (let sx = 0; sx < samples; sx += 1) {
                    const color = scene(((x + (sx + 0.5) / samples) / width) * ASPECT, (y + (sy + 0.5) / samples) / height);
                    red += color[0];
                    green += color[1];
                    blue += color[2];
                }
            }
            const count = samples * samples;
            // In den kleinen Vorschaubilder stört das Raster nur, es kostet Platz
            const dither = samples === 1 ? 0 : (bayer[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 1.5;
            const offset = (y * width + x) * 3;
            pixels[offset] = clamp(Math.round(red / count + dither), 0, 255);
            pixels[offset + 1] = clamp(Math.round(green / count + dither), 0, 255);
            pixels[offset + 2] = clamp(Math.round(blue / count + dither), 0, 255);
        }
    }
    return encodePng(width, height, pixels);
};

// ─── Hauptprogramm ───────────────────────────────────────────────────────────

const target = path.join(rootDir, 'public', 'hintergruende');
fs.mkdirSync(target, { recursive: true });
for (const [name, scene] of Object.entries(scenes)) {
    for (const [suffix, width, height] of [
        ['', WIDTH, HEIGHT],
        ['-klein', SMALL_WIDTH, SMALL_HEIGHT],
    ]) {
        const file = path.join(target, `${name}${suffix}.png`);
        fs.writeFileSync(file, render(scene, width, height));
        console.log(`  ${name}${suffix}.png`.padEnd(32) + `${Math.round(fs.statSync(file).size / 1024)} KB`);
    }
}
