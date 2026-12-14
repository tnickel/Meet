// Nachbearbeitung einer Freistellung am Kamerabild, mit WebGL2 auf der Grafikkarte:
//  1. Deckkraft an der Kante: Das Modell liefert sie nur grob und weich. Aus den Farben wird
//     sie genauer: Person und alter Hintergrund werden aus der sicheren Umgebung geschätzt;
//     ein Randpixel liegt auf der Strecke zwischen beiden, und wo auf dieser Strecke, sagt
//     seine Deckkraft. (Nur wo sich beide farblich unterscheiden und das Modell unsicher ist,
//     sonst bleibt das Modell.)
//  2. In der Zeit glätten: wo sich das Bild nicht ändert, bleibt die Deckkraft vom letzten
//     Bild; wo es sich ändert, folgt sie sofort. Das nimmt das Flackern, ohne nachzuziehen.
//  3. Farben säubern („entmischen"): an der Kante und in Haaren stammt die Farbe teils vom alten
//     Hintergrund. Er wird herausgerechnet; in dünnen Haaren zählt die Farbe aus dem Inneren.
//  4. Zusammensetzen: Person vor Weichzeichner oder Bild. Der Weichzeichner verschwimmt nur
//     den geschätzten Hintergrund (ohne Person), damit an der Kante nichts blutet.
// Diese Datei weiß nichts von LiveKit oder einem bestimmten Modell.

// Ohne Gleitkomma-Rahmenpuffer (selten) rechnen die Zwischenbilder mit 8 Bit: etwas körniger
const GLEITKOMMA = ['EXT_color_buffer_half_float', 'EXT_color_buffer_float'];

const SCHEITEL = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
    // Ein Dreieck über die ganze Fläche
    vec2 ecke = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    v_uv = ecke * 0.5 + 0.5;
    gl_Position = vec4(ecke, 0.0, 1.0);
}`;

const KASTEN = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_quelle;
uniform vec2 u_schritt;
uniform int u_radius;
uniform int u_waagerecht;
void main() {
    vec4 summe = vec4(0.0);
    for (int k = -u_radius; k <= u_radius; k++) {
        vec2 versatz = u_waagerecht == 1 ? vec2(float(k), 0.0) : vec2(0.0, float(k));
        summe += texture(u_quelle, v_uv + versatz * u_schritt);
    }
    v_out = summe / float(2 * u_radius + 1);
}`;

const GEWICHT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_bild;
uniform sampler2D u_deck;
uniform int u_person;
void main() {
    // Farbe mal Gewicht. Nach dem Weichzeichnen teilt die Summe der Gewichte (im vierten
    // Kanal) das Ergebnis: Es zählt nur, was sicher zur Person oder zum Hintergrund gehört
    float a = texture(u_deck, v_uv).r;
    float gewicht = u_person == 1 ? a * a : (1.0 - a) * (1.0 - a);
    v_out = vec4(texture(u_bild, v_uv).rgb * gewicht, gewicht);
}`;

const STUFE = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_bild;
uniform sampler2D u_deck;
uniform int u_person;
uniform vec2 u_bogen;
void main() {
    // Farbe mal Gewicht, mit einer Weichstufe: sicher Person (oder sicher Hintergrund) zählt
    // voll, dazwischen nimmt das Gewicht ab. Das Modell ist sich an der Kante unsicher, und
    // gerade dort dürfen seine Pixel die Schätzung nicht verfälschen
    float a = texture(u_deck, v_uv).r;
    float sicher = u_person == 1 ? a : 1.0 - a;
    float gewicht = smoothstep(u_bogen.x, u_bogen.y, sicher);
    v_out = vec4(texture(u_bild, v_uv).rgb * gewicht, gewicht);
}`;

const SCHAETZUNG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_bild;
uniform sampler2D u_alpha;
uniform sampler2D u_alter;
uniform sampler2D u_personenFarbe;
uniform float u_empfindlich;
void main() {
    float a = texture(u_alpha, v_uv).r;
    vec4 innen = texture(u_personenFarbe, v_uv);
    vec4 alt = texture(u_alter, v_uv);
    // Ohne Schätzung von Person oder Hintergrund in der Nähe bleibt die Deckkraft des Modells
    if (innen.a < 0.0001 || alt.a < 0.0001) {
        v_out = vec4(a, 0.0, 0.0, 1.0);
        return;
    }
    vec3 person = innen.rgb / innen.a;
    vec3 altFarbe = alt.rgb / alt.a;
    vec3 richtung = person - altFarbe;
    float laenge = dot(richtung, richtung);
    // Wohin auf der Strecke zwischen Hintergrund und Person passt dieses Pixel?
    vec3 farbe = texture(u_bild, v_uv).rgb;
    float schaetzung = clamp(dot(farbe - altFarbe, richtung) / max(laenge, 0.000001), 0.0, 1.0);
    // Nur zählen, wo sich beide farblich unterscheiden, das Modell unsicher ist und das Pixel
    // auf der Strecke zwischen beiden liegt: ein dritter Farbton gehört weder dazu
    vec3 rest = (farbe - altFarbe) - schaetzung * richtung;
    float sicher = smoothstep(u_empfindlich, u_empfindlich * 4.0, laenge) * (1.0 - smoothstep(0.2, 0.45, sqrt(dot(rest, rest) / max(laenge, 0.000001))));
    float band = smoothstep(0.02, 0.2, a) * (1.0 - smoothstep(0.9, 0.995, a));
    v_out = vec4(mix(a, schaetzung, sicher * band), 0.0, 0.0, 1.0);
}`;

const ZEITTEIL = `
    if (u_zeit > 0.0) {
        // Ändert sich das Bild hier nicht, war das letzte Bild ebenso gut: dann dabei bleiben.
        // Sonst gleich folgen
        vec3 unterschied = abs(farbe - texture(u_bildVorher, v_uv).rgb);
        float aenderung = max(unterschied.r, max(unterschied.g, unterschied.b));
        float gewicht = mix(1.0 - u_zeit, 0.92, smoothstep(0.02, 0.09, aenderung));
        q = mix(texture(u_vorher, v_uv).r, q, gewicht);
    }
    // Weiche Schwelle: Zaghafte Werte weit im Hintergrund oder weit im Körper werden
    // eindeutig; die Kante selbst bleibt weich
    if (u_schwelle.x > 0.0 || u_schwelle.y < 1.0) q = smoothstep(u_schwelle.x, u_schwelle.y, q);
    v_out = vec4(q, 0.0, 0.0, 1.0);
}`;

const DECKKRAFT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_schaetzung;
uniform sampler2D u_bild;
uniform sampler2D u_vorher;
uniform sampler2D u_bildVorher;
uniform float u_zeit;
uniform vec2 u_schwelle;
void main() {
    vec3 farbe = texture(u_bild, v_uv).rgb;
    float q = texture(u_schaetzung, v_uv).r;${ZEITTEIL}`;

const VERKLEINERN = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_quelle;
uniform vec2 u_schritt;
void main() {
    // Mittel aus vier Pixeln im Abstand von zwei: ein Viertel der Auflösung je Richtung
    vec2 ecken[4] = vec2[4](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0));
    vec4 summe = vec4(0.0);
    for (int k = 0; k < 4; k++) summe += texture(u_quelle, v_uv + u_schritt * ecken[k]);
    v_out = summe * 0.25;
}`;

const KOPIEREN = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_quelle;
void main() {
    v_out = vec4(texture(u_quelle, v_uv).rgb, 1.0);
}`;

const ZUSAMMEN = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_bild;
uniform sampler2D u_deck;
uniform sampler2D u_personenFarbe;
uniform sampler2D u_alterHintergrund;
uniform sampler2D u_hintergrund;
uniform int u_hintergrundGewichtet;
void main() {
    float a = texture(u_deck, v_uv).r;
    vec3 farbe = texture(u_bild, v_uv).rgb;
    vec4 innen = texture(u_personenFarbe, v_uv);
    vec3 innenFarbe = innen.a > 0.0001 ? innen.rgb / innen.a : farbe;
    // Entmischen: Ein Randpixel ist eine Mischung aus Person und altem Hintergrund
    // (farbe = a * person + (1 - a) * alt). Der alte Hintergrund wird herausgerechnet.
    // In dünnen Haaren ist das unzuverlässig: dort zählt die Farbe aus dem Inneren
    vec4 alt = texture(u_alterHintergrund, v_uv);
    vec3 altFarbe = alt.a > 0.0001 ? alt.rgb / alt.a : farbe;
    vec3 sauber = clamp((farbe - (1.0 - a) * altFarbe) / max(a, 0.1), 0.0, 1.0);
    vec3 person = mix(innenFarbe, sauber, smoothstep(0.15, 0.5, a));
    vec4 hintergrund = texture(u_hintergrund, v_uv);
    if (u_hintergrundGewichtet == 1) hintergrund = vec4(hintergrund.rgb / max(hintergrund.a, 0.0001), 1.0);
    v_out = vec4(mix(hintergrund.rgb, person, a), 1.0);
}`;

// Ein Zeichenziel: eine Textur mit Rahmenpuffer, in einer Größe
function zielAnlegen(gl, breite, hoehe, intern, typ) {
    const textur = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, textur);
    gl.texImage2D(gl.TEXTURE_2D, 0, intern, breite, hoehe, 0, gl.RGBA, typ, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const rahmen = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, rahmen);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textur, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { textur, rahmen, breite, hoehe };
}

function zielLoeschen(gl, { textur, rahmen }) {
    gl.deleteFramebuffer(rahmen);
    gl.deleteTexture(textur);
}

function programmBauen(gl, quelltext) {
    const uebersetzen = (art, inhalt) => {
        const shader = gl.createShader(art);
        gl.shaderSource(shader, inhalt);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader lässt sich nicht übersetzen: ${gl.getShaderInfoLog(shader)}`);
        return shader;
    };
    const p = gl.createProgram();
    gl.attachShader(p, uebersetzen(gl.VERTEX_SHADER, SCHEITEL));
    gl.attachShader(p, uebersetzen(gl.FRAGMENT_SHADER, quelltext));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Programm lässt sich nicht verbinden: ${gl.getProgramInfoLog(p)}`);
    const stellen = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i += 1) {
        const eigenschaft = gl.getActiveUniform(p, i);
        stellen[eigenschaft.name] = gl.getUniformLocation(p, eigenschaft.name);
    }
    return { programm: p, stellen };
}

// Kennzeichnet eine ganze Zahl für eine Einstellung (uniform int)
const GANZ = (wert) => ({ ganzzahlig: wert });

// Erstellt die Nachbearbeitung für einen WebGL2-Kontext. Vor dem ersten Aufruf: resize()
export function createRefinement(gl) {
    const gleitkomma = GLEITKOMMA.map((name) => gl.getExtension(name)).find(Boolean) ?? null;
    const intern = gleitkomma ? gl.RGBA16F : gl.RGBA8;
    const typ = gleitkomma ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    // Ein leeres Feld: Manche Grafikkarten verlangen eines vor dem Zeichnen ohne Eckpunkte
    const feld = gl.createVertexArray();
    gl.bindVertexArray(feld);
    gl.disable(gl.BLEND);
    // Zeilen von Zahlen ohne Auffüllung lesen: sonst verlangt die Grafikkarte je Zeile eine Länge
    // teilbar durch 4, und eine Deckkraft mit 674 Pixel Breite würde gar nicht eingeladen
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    const programme = new Map();
    // Setzt ein Programm und seine Werte: Zahl, Wahr/Falsch, [x, y], GANZ(n) oder eine Textur
    const einstellungen = (quelltext, werte) => {
        if (!programme.has(quelltext)) programme.set(quelltext, programmBauen(gl, quelltext));
        const { programm: p, stellen } = programme.get(quelltext);
        gl.useProgram(p);
        let einheit = 0;
        for (const [name, wert] of Object.entries(werte)) {
            const stelle = stellen[name];
            if (!stelle) continue;
            if (typeof wert === 'number') gl.uniform1f(stelle, wert);
            else if (typeof wert === 'boolean') gl.uniform1i(stelle, wert ? 1 : 0);
            else if (Array.isArray(wert)) gl.uniform2f(stelle, wert[0], wert[1]);
            else if (!wert) continue; // kein erstes Bild vorher: die Zeitglättung ist dann aus
            else if ('ganzzahlig' in wert) gl.uniform1i(stelle, wert.ganzzahlig);
            else {
                gl.activeTexture(gl.TEXTURE0 + einheit);
                gl.bindTexture(gl.TEXTURE_2D, wert);
                gl.uniform1i(stelle, einheit);
                einheit += 1;
            }
        }
    };

    let breite = 0;
    let hoehe = 0;
    let ziele = null;
    // Die rohe Deckkraft des Modells (Rot, 8 Bit, weich gefiltert)
    let alphaTextur = null;
    let alphaPuffer = null;
    let alphaGroesse = '';
    // Das Kamerabild: abwechselnd zwei Texturen, damit das letzte Bild für den Vergleich bleibt
    const bild = [null, null];
    let bildIndex = 0;
    let hatVorher = false;
    let deckIndex = 0;
    const hintergrundTextur = gl.createTexture();
    let hintergrundQuelle = null;

    const zeichnen = (auf) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, auf ? auf.rahmen : null);
        gl.viewport(0, 0, auf ? auf.breite : breite, auf ? auf.hoehe : hoehe);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    // Kasten-Weichzeichner in beiden Richtungen: erst waagerecht in den Zwischenspeicher
    // (gleiche Größe wie das Ziel), dann senkrecht ins Ziel
    const kasten = (quelle, zwischenspeicher, auf, radius) => {
        const r = GANZ(Math.max(1, Math.round(radius)));
        const schritt = [1 / auf.breite, 1 / auf.hoehe];
        einstellungen(KASTEN, { u_quelle: quelle, u_schritt: schritt, u_radius: r, u_waagerecht: GANZ(1) });
        zeichnen(zwischenspeicher);
        einstellungen(KASTEN, { u_quelle: zwischenspeicher.textur, u_schritt: schritt, u_radius: r, u_waagerecht: GANZ(0) });
        zeichnen(auf);
    };

    const bildTextur = () => bild[bildIndex];

    return {
        get gleitkomma() {
            return Boolean(gleitkomma);
        },
        get groesse() {
            return [breite, hoehe];
        },
        // Richtet alle Puffer auf eine Bildgröße ein (andere Kamera, Drehung)
        resize(neuBreite, neuHoehe) {
            if (neuBreite === breite && neuHoehe === hoehe) return;
            if (ziele) Object.values(ziele).flat().forEach((teil) => zielLoeschen(gl, teil));
            breite = neuBreite;
            hoehe = neuHoehe;
            const kleinBreite = Math.max(1, Math.round(breite / 4));
            const kleinHoehe = Math.max(1, Math.round(hoehe / 4));
            ziele = {
                // Zwischenlager für die Rechnung eines Bilds
                lager: zielAnlegen(gl, breite, hoehe, intern, typ),
                zeile: zielAnlegen(gl, breite, hoehe, intern, typ),
                // Schätzungen der Person und des alten Hintergrunds (Farbe samt Gewicht im vierten Kanal)
                personenFarbe: zielAnlegen(gl, breite, hoehe, intern, typ),
                alterHintergrund: zielAnlegen(gl, breite, hoehe, intern, typ),
                deck: [zielAnlegen(gl, breite, hoehe, intern, typ), zielAnlegen(gl, breite, hoehe, intern, typ)],
                lese: zielAnlegen(gl, breite, hoehe, gl.RGBA8, gl.UNSIGNED_BYTE),
                klein: [zielAnlegen(gl, kleinBreite, kleinHoehe, intern, typ), zielAnlegen(gl, kleinBreite, kleinHoehe, intern, typ)],
                kleinZeile: zielAnlegen(gl, kleinBreite, kleinHoehe, intern, typ),
            };
            hatVorher = false;
        },
        // Das neue Kamerabild: VideoFrame, Video-Element oder Zeichenblatt. Muss vor verfeinern stehen
        bild(quelle) {
            // Das vorige Bild rückt in die andere Textur; diese hier wird überschrieben
            bildIndex = 1 - bildIndex;
            if (!bild[bildIndex]) {
                bild[bildIndex] = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, bild[bildIndex]);
                // Ohne Filter-Einstellungen wäre die Textur unvollständig (keine Zwischenstufen) und läse sich schwarz
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            }
            // Bilder stammen mit oberster Zeile zuerst, die Grafikkarte zählt von unten: beim
            // Einladen drehen, dann stimmen Kamerabild, Zwischenbilder und Zeichenfläche überein
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.bindTexture(gl.TEXTURE_2D, bild[bildIndex]);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, quelle);
        },
        // Die grobe Deckkraft des Modells (0 bis 1 je Pixel) in ihrer eigenen Auflösung
        alpha(werte, alphaBreite, alphaHoehe) {
            const groesse = `${alphaBreite}x${alphaHoehe}`;
            if (groesse !== alphaGroesse) {
                if (alphaTextur) gl.deleteTexture(alphaTextur);
                alphaTextur = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, alphaTextur);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, alphaBreite, alphaHoehe, 0, gl.RED, gl.UNSIGNED_BYTE, null);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                alphaPuffer = new Uint8Array(alphaBreite * alphaHoehe);
                alphaGroesse = groesse;
            }
            for (let i = 0; i < werte.length; i += 1) alphaPuffer[i] = 255 * Math.min(1, Math.max(0, werte[i]));
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.bindTexture(gl.TEXTURE_2D, alphaTextur);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, alphaBreite, alphaHoehe, gl.RED, gl.UNSIGNED_BYTE, alphaPuffer);
        },
        // Macht aus grober Deckkraft und Kamerabild die feine Deckkraft.
        //   umkreis:      wie weit (in Pixeln eines 720-Zeilen-Bilds) die Farben von Person und
        //                 Hintergrund zusammengefasst werden; mit der Auflösung mitgerechnet
        //   empfindlich:  ab welcher Farbdifferenz (im Quadrat) die Schätzung zählt
        //   zeit:         Anteil vom letzten Bild, wo sich das Kamerabild nicht ändert (0: aus)
        //   schwelle:     [von, bis] einer weichen Schwelle auf das Ergebnis
        verfeinern({ umkreis = 12, empfindlich = 0.002, zeit = 0.93, schwelle = [0, 1] } = {}) {
            const { lager, klein, kleinZeile } = ziele;
            // Die Schätzungen sind von Natur aus weich: sie rechnen im Viertel der Auflösung
            const radius = Math.max(1, Math.round((umkreis * Math.max(breite, hoehe)) / 720 / 4));
            // Der alte Hintergrund ohne Person: nur sicherer Hintergrund zählt
            einstellungen(STUFE, { u_bild: bildTextur(), u_deck: alphaTextur, u_person: GANZ(0), u_bogen: [0.05, 0.3] });
            zeichnen(lager);
            einstellungen(VERKLEINERN, { u_quelle: lager.textur, u_schritt: [1 / breite, 1 / hoehe] });
            zeichnen(klein[0]);
            kasten(klein[0].textur, kleinZeile, klein[0], radius);
            // Die Person: nur der sichere Körper zählt
            einstellungen(STUFE, { u_bild: bildTextur(), u_deck: alphaTextur, u_person: GANZ(1), u_bogen: [0.9, 0.995] });
            zeichnen(lager);
            einstellungen(VERKLEINERN, { u_quelle: lager.textur, u_schritt: [1 / breite, 1 / hoehe] });
            zeichnen(klein[1]);
            kasten(klein[1].textur, kleinZeile, klein[1], radius);
            // Die Deckkraft aus den Farben, dann die Zeitglättung
            einstellungen(SCHAETZUNG, { u_bild: bildTextur(), u_alpha: alphaTextur, u_alter: klein[0].textur, u_personenFarbe: klein[1].textur, u_empfindlich: empfindlich });
            zeichnen(lager);
            const naechster = 1 - deckIndex;
            einstellungen(DECKKRAFT, {
                u_schaetzung: lager.textur,
                u_bild: bildTextur(),
                u_vorher: ziele.deck[deckIndex].textur,
                u_bildVorher: bild[1 - bildIndex],
                u_zeit: hatVorher && bild[1 - bildIndex] ? zeit : 0,
                u_schwelle: schwelle,
            });
            zeichnen(ziele.deck[naechster]);
            deckIndex = naechster;
            hatVorher = true;
        },
        // Setzt die feine Deckkraft vor einen Hintergrund und zeichnet auf die Zeichenfläche:
        // { weich: Radius in Pixeln eines 720-Zeilen-Bilds } für den Weichzeichner,
        // { bildQuelle, neu } für ein Bild (es muss die Größe der Zeichenfläche haben; neu: es
        // hat sich geändert und wird neu eingeladen). Nichts davon: das Kamerabild unverändert
        zusammensetzen({ weich = 0, bildQuelle = null, neu = false } = {}) {
            const { lager, zeile, personenFarbe, alterHintergrund, deck, klein, kleinZeile } = ziele;
            const massstab = Math.max(breite, hoehe) / 720;
            // Die Farbe der Person aus dem sicheren Inneren (nach der feinen Deckkraft)
            einstellungen(GEWICHT, { u_bild: bildTextur(), u_deck: deck[deckIndex].textur, u_person: GANZ(1) });
            zeichnen(personenFarbe);
            kasten(personenFarbe.textur, zeile, personenFarbe, 5 * massstab);
            // Der alte Hintergrund (nach der feinen Deckkraft): zum Entmischen der Randpixel
            einstellungen(GEWICHT, { u_bild: bildTextur(), u_deck: deck[deckIndex].textur, u_person: GANZ(0) });
            zeichnen(alterHintergrund);
            kasten(alterHintergrund.textur, zeile, alterHintergrund, 4 * massstab);
            let hintergrund = null;
            let gewichtet = false;
            if (weich > 0) {
                // Der Hintergrund ohne Person: verkleinert und weichgezeichnet. Zwei Weichzeichner
                // übereinander ergeben zusammen einen breiten (an 720 Zeilen: rund 11 Pixel Streuung)
                einstellungen(VERKLEINERN, { u_quelle: alterHintergrund.textur, u_schritt: [1 / breite, 1 / hoehe] });
                zeichnen(klein[0]);
                const r = Math.max(1, Math.round((weich * massstab) / 4));
                kasten(klein[0].textur, kleinZeile, klein[1], r);
                kasten(klein[1].textur, kleinZeile, klein[0], r);
                hintergrund = klein[0].textur;
                gewichtet = true;
            } else {
                if (neu || hintergrundQuelle !== bildQuelle) {
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
                    gl.bindTexture(gl.TEXTURE_2D, hintergrundTextur);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bildQuelle);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                    hintergrundQuelle = bildQuelle;
                }
                hintergrund = hintergrundTextur;
            }
            einstellungen(ZUSAMMEN, {
                u_bild: bildTextur(),
                u_deck: deck[deckIndex].textur,
                u_personenFarbe: personenFarbe.textur,
                u_alterHintergrund: alterHintergrund.textur,
                u_hintergrund: hintergrund,
                u_hintergrundGewichtet: GANZ(gewichtet),
            });
            zeichnen(null);
        },
        // Liest die feine Deckkraft aus (nur für Prüfungen): 0 bis 255 je Pixel, Zeile für Zeile
        alphaLesen() {
            einstellungen(KOPIEREN, { u_quelle: ziele.deck[deckIndex].textur });
            zeichnen(ziele.lese);
            const puffer = new Uint8Array(breite * hoehe * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, ziele.lese.rahmen);
            gl.readPixels(0, 0, breite, hoehe, gl.RGBA, gl.UNSIGNED_BYTE, puffer);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const ergebnis = new Uint8Array(breite * hoehe);
            // WebGL liefert die Zeilen von unten nach oben
            for (let y = 0; y < hoehe; y += 1) {
                const von = (hoehe - 1 - y) * breite * 4;
                const nach = y * breite;
                for (let x = 0; x < breite; x += 1) ergebnis[nach + x] = puffer[von + x * 4];
            }
            return ergebnis;
        },
        aufraeumen() {
            if (ziele) Object.values(ziele).flat().forEach((teil) => zielLoeschen(gl, teil));
            ziele = null;
            if (alphaTextur) gl.deleteTexture(alphaTextur);
            alphaTextur = null;
            alphaGroesse = '';
            for (const textur of bild) if (textur) gl.deleteTexture(textur);
            bild[0] = bild[1] = null;
            gl.deleteTexture(hintergrundTextur);
            hintergrundQuelle = null;
            for (const { programm: p } of programme.values()) gl.deleteProgram(p);
            programme.clear();
            gl.deleteVertexArray(feld);
            hatVorher = false;
        },
    };
}
