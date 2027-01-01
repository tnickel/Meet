// Nachbearbeitung einer Freistellung am Kamerabild, mit WebGL2 auf der Grafikkarte:
//  1. Genaue Kante („geführter Filter"): Das Modell liefert die Deckkraft grob (256 Pixel für
//     die ganze Person). In jedem kleinen Fenster wird gerechnet, wie die Deckkraft mit den
//     Farben des Kamerabilds zusammenhängt, und dieser Zusammenhang auf das volle Bild
//     angewendet: Die Kante rückt dorthin, wo im Bild wirklich eine ist. Das kommt auch mit
//     gemusterter Kleidung und unruhigem Hintergrund zurecht. Nur am Rand der Person; weit
//     drinnen und weit draußen bleibt das Modell.
//  2. Den Umriss merken: Wer vor der Kamera sitzt, bleibt meist, wo er ist. Darum merkt sich
//     diese Datei den Umriss und dazu das Kamerabild, zu dem er gehört. Solange sich das Bild an
//     einer Stelle nicht ändert, gilt dort der gemerkte Umriss, auch wenn das Modell schwankt
//     (das wäre das Flimmern). Wo sich etwas bewegt, wird er sofort nachgeführt. Mitten in der
//     Person wird langsamer gelöscht als ergänzt: lieber kurz ein Stück Raum als ein Loch im
//     Körper.
//  3. Farben säubern („entmischen"): an der Kante und in Haaren stammt die Farbe teils vom alten
//     Hintergrund. Er wird herausgerechnet; in dünnen Haaren zählt die Farbe aus dem Inneren.
//  4. Zusammensetzen: Person vor Weichzeichner oder Bild. Der Weichzeichner verschwimmt nur
//     den geschätzten Hintergrund (ohne Person), damit an der Kante nichts blutet.
// Alles außer der Kante selbst rechnet im Viertel der Auflösung: das schafft auch eine kleine
// Grafikeinheit. Diese Datei weiß nichts von LiveKit oder einem bestimmten Modell.

// Ohne Gleitkomma-Rahmenpuffer (selten) entfällt der geführte Filter, und die Zwischenbilder
// rechnen mit 8 Bit: etwas körniger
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
uniform vec2 u_schritt;
void main() {
    // Farbe mal Gewicht, aus vier Stellen gemittelt (das Ziel hat ein Viertel der Auflösung). Nach dem Weichzeichnen teilt die Summe der Gewichte (im vierten
    // Kanal) das Ergebnis: Es zählt nur, was sicher zur Person oder zum Hintergrund gehört
    vec2 ecken[4] = vec2[4](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0));
    v_out = vec4(0.0);
    for (int k = 0; k < 4; k++) {
        vec2 ort = v_uv + u_schritt * ecken[k];
        float a = texture(u_deck, ort).r;
        float gewicht = u_person == 1 ? a * a : (1.0 - a) * (1.0 - a);
        v_out += 0.25 * vec4(texture(u_bild, ort).rgb * gewicht, gewicht);
    }
}`;

// Liest die Deckkraft des Modells. Sie gilt für u_bereich (x, y, Breite, Höhe im Bild, von unten
// gezählt), außerhalb ist keine Person. Weich gelesen (B-Spline aus vier Zugriffen), sonst
// zeichneten sich die groben Pixel des Modells als Treppen ab. u_bogen: Werte darunter sind
// sicher Hintergrund, darüber sicher Person
const MODELLTEIL = `
uniform sampler2D u_alpha;
uniform vec4 u_bereich;
uniform vec2 u_bogen;
float modell(vec2 uv) {
    vec2 ort = (uv - u_bereich.xy) / u_bereich.zw;
    if (any(lessThan(ort, vec2(0.0))) || any(greaterThan(ort, vec2(1.0)))) return 0.0;
    vec2 groesse = vec2(textureSize(u_alpha, 0));
    vec2 punkt = ort * groesse - 0.5;
    vec2 f = fract(punkt);
    vec2 ecke = floor(punkt) + 0.5;
    vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
    vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
    vec2 w3 = f * f * f / 6.0;
    vec2 w2 = 1.0 - w0 - w1 - w3;
    vec2 g0 = w0 + w1;
    vec2 g1 = w2 + w3;
    vec2 p0 = (ecke - 1.0 + w1 / g0) / groesse;
    vec2 p1 = (ecke + 1.0 + w3 / g1) / groesse;
    float a = g0.y * (g0.x * texture(u_alpha, p0).r + g1.x * texture(u_alpha, vec2(p1.x, p0.y)).r)
            + g1.y * (g0.x * texture(u_alpha, vec2(p0.x, p1.y)).r + g1.x * texture(u_alpha, p1).r);
    return smoothstep(u_bogen.x, u_bogen.y, a);
}`;

// Das Kamerabild im Viertel der Auflösung, im vierten Kanal die Deckkraft des Modells
const KLEINBILD = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_bild;
uniform vec2 u_schritt;${MODELLTEIL}
void main() {
    vec2 ecken[4] = vec2[4](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0));
    vec3 summe = vec3(0.0);
    for (int k = 0; k < 4; k++) summe += texture(u_bild, v_uv + u_schritt * ecken[k]).rgb;
    v_out = vec4(summe * 0.25, modell(v_uv));
}`;

// Geführter Filter, Teil 1: Mittelwerte und Produkte von Farbe (f) und Deckkraft (p) über ein
// Fenster, erst waagerecht (dabei entstehen die Produkte), dann senkrecht. Die Farben zählen ab
// der Mitte (-0,5 bis 0,5), das hält die Zahlen klein und genau
const MOMENTE = `#version 300 es
precision highp float;
layout(location = 0) out vec4 v_mittel;
layout(location = 1) out vec4 v_gemischt;
layout(location = 2) out vec4 v_quadrat;
layout(location = 3) out vec4 v_rest;
uniform sampler2D u_quelle;
uniform int u_radius;
void main() {
    ivec2 ort = ivec2(gl_FragCoord.xy);
    int rechts = textureSize(u_quelle, 0).x - 1;
    v_mittel = v_gemischt = v_quadrat = v_rest = vec4(0.0);
    for (int k = -u_radius; k <= u_radius; k++) {
        vec4 w = texelFetch(u_quelle, ivec2(clamp(ort.x + k, 0, rechts), ort.y), 0);
        vec3 f = w.rgb - 0.5;
        v_mittel += vec4(f, w.a);
        v_gemischt += vec4(f * w.a, f.r * f.r);
        v_quadrat += vec4(f.r * f.g, f.r * f.b, f.g * f.g, f.g * f.b);
        v_rest += vec4(f.b * f.b, 0.0, 0.0, 0.0);
    }
    float teil = 1.0 / float(2 * u_radius + 1);
    v_mittel *= teil;
    v_gemischt *= teil;
    v_quadrat *= teil;
    v_rest *= teil;
}`;

// Teil 2: die senkrechte Summe, dann je Fenster die Gerade „Deckkraft = a · Farbe + b", die am
// besten passt. u_ruhe dämpft sie, wo das Fenster fast einfarbig ist
const GERADE = `#version 300 es
precision highp float;
out vec4 v_out;
uniform sampler2D u_mittel;
uniform sampler2D u_gemischt;
uniform sampler2D u_quadrat;
uniform sampler2D u_rest;
uniform int u_radius;
uniform float u_ruhe;
void main() {
    ivec2 ort = ivec2(gl_FragCoord.xy);
    int oben = textureSize(u_mittel, 0).y - 1;
    vec4 mittel = vec4(0.0);
    vec4 gemischt = vec4(0.0);
    vec4 quadrat = vec4(0.0);
    float rest = 0.0;
    for (int k = -u_radius; k <= u_radius; k++) {
        ivec2 stelle = ivec2(ort.x, clamp(ort.y + k, 0, oben));
        mittel += texelFetch(u_mittel, stelle, 0);
        gemischt += texelFetch(u_gemischt, stelle, 0);
        quadrat += texelFetch(u_quadrat, stelle, 0);
        rest += texelFetch(u_rest, stelle, 0).r;
    }
    float teil = 1.0 / float(2 * u_radius + 1);
    mittel *= teil;
    gemischt *= teil;
    quadrat *= teil;
    rest *= teil;
    vec3 f = mittel.rgb;
    vec3 zusammenhang = gemischt.rgb - f * mittel.a;
    float rr = gemischt.a - f.r * f.r + u_ruhe;
    float rg = quadrat.x - f.r * f.g;
    float rb = quadrat.y - f.r * f.b;
    float gg = quadrat.z - f.g * f.g + u_ruhe;
    float gb = quadrat.w - f.g * f.b;
    float bb = rest - f.b * f.b + u_ruhe;
    // Die Matrix ist symmetrisch: Umkehrung über die Unterdeterminanten
    vec3 k0 = vec3(gg * bb - gb * gb, gb * rb - rg * bb, rg * gb - gg * rb);
    vec3 k1 = vec3(k0.y, rr * bb - rb * rb, rb * rg - rr * gb);
    vec3 k2 = vec3(k0.z, k1.z, rr * gg - rg * rg);
    float det = rr * k0.x + rg * k0.y + rb * k0.z;
    vec3 a = vec3(dot(k0, zusammenhang), dot(k1, zusammenhang), dot(k2, zusammenhang)) / max(det, 1e-12);
    v_out = vec4(a, mittel.a - dot(a, f));
}`;

// Was sich gegenüber dem gemerkten Bild geändert hat: je Farbe (0,5 ist unverändert), im
// vierten Kanal der Betrag. Die kleinste Zwischenstufe davon ist der Mittelwert des ganzen Bilds:
// so weit ändert es sich durch Belichtung und Rauschen von selbst
const BEWEGUNG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_klein;
uniform sampler2D u_gedaechtnis;
void main() {
    vec3 d = clamp(texture(u_klein, v_uv).rgb - texture(u_gedaechtnis, v_uv).rgb, -0.1, 0.1);
    v_out = vec4(d * 5.0 + 0.5, max(abs(d.r), max(abs(d.g), abs(d.b))) * 10.0);
}`;

const AENDERUNGSTEIL = `
uniform sampler2D u_bewegung;
uniform float u_reaktion;
uniform float u_rauschen;
// 0: hier ist alles wie gemerkt, 1: hier hat sich etwas bewegt
float aenderung(vec2 uv) {
    vec4 ganz = textureLod(u_bewegung, vec2(0.5), 20.0);
    vec3 d = abs(textureLod(u_bewegung, uv, 1.0).rgb - ganz.rgb) / 5.0;
    float ab = u_reaktion + u_rauschen * 0.1 * ganz.a;
    return smoothstep(ab, 2.0 * ab, max(d.r, max(d.g, d.b)));
}`;

// Bewegung (rot) und gemerkter Umriss (grün), um danach über die Umgebung gemittelt zu werden
const NAEHE = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_gedaechtnis;${AENDERUNGSTEIL}
void main() {
    v_out = vec4(aenderung(v_uv), texture(u_gedaechtnis, v_uv).a, 0.0, 1.0);
}`;

// Führt den gemerkten Umriss nach. Ergebnis: das gemerkte Bild mit dem Umriss im vierten Kanal,
// und dazu, wie schnell hier ergänzt (rot) und gelöscht (grün) werden darf
const GEDAECHTNIS = `#version 300 es
precision highp float;
in vec2 v_uv;
layout(location = 0) out vec4 v_gedaechtnis;
layout(location = 1) out vec4 v_tempo;
uniform sampler2D u_klein;
uniform sampler2D u_gedaechtnis;
uniform sampler2D u_naehe;
uniform float u_ruhetempo;
uniform float u_schutz;
uniform float u_mindestens;${AENDERUNGSTEIL}
void main() {
    vec4 jetzt = texture(u_klein, v_uv);
    vec4 gemerkt = texture(u_gedaechtnis, v_uv);
    vec2 naehe = texture(u_naehe, v_uv).rg;
    // Auch Bewegung nebenan zählt: Gibt die Person eine Stelle frei, die ihr in der Farbe
    // gleicht, ändert sich dort selbst fast nichts
    float folgen = max(aenderung(v_uv), smoothstep(0.03, 0.25, naehe.r));
    float ergaenzen = mix(min(1.0, 2.0 * u_ruhetempo), 1.0, folgen);
    float innen = smoothstep(0.85, 0.99, naehe.g);
    float loeschen = mix(u_ruhetempo, 1.0, folgen) * (1.0 - 0.9 * u_schutz * innen);
    vec2 tempo = max(vec2(ergaenzen, loeschen), vec2(u_mindestens));
    float hier = jetzt.a > gemerkt.a ? tempo.r : tempo.g;
    // Das Bild wird nur so weit übernommen wie der Umriss. Sonst gälte eine Änderung als
    // erledigt, bevor der Umriss ihr gefolgt ist
    float bildTempo = mix(max(folgen, max(0.05, u_mindestens)), hier, smoothstep(0.05, 0.3, abs(jetzt.a - gemerkt.a)));
    v_gedaechtnis = vec4(mix(gemerkt.rgb, jetzt.rgb, bildTempo), mix(gemerkt.a, jetzt.a, hier));
    v_tempo = vec4(tempo, 0.0, 1.0);
}`;

const DECKKRAFT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 v_out;
uniform sampler2D u_bild;
uniform sampler2D u_gerade;
uniform sampler2D u_umgebung;
uniform sampler2D u_tempo;
uniform sampler2D u_vorher;
uniform float u_kante;
uniform float u_zugabe;
uniform vec2 u_band;
uniform float u_weichheit;${MODELLTEIL}
void main() {
    float q = modell(v_uv);
    float umgebung = texture(u_umgebung, v_uv).a;
    if (u_kante > 0.0) {
        vec4 gerade = texture(u_gerade, v_uv);
        float genau = clamp(dot(gerade.rgb, texture(u_bild, v_uv).rgb - 0.5) + gerade.a, 0.0, 1.0);
        // Nur am Rand: weit drinnen gilt Person, weit draußen Hintergrund
        genau = mix(genau, step(0.5, umgebung), 1.0 - smoothstep(u_band.x, u_band.y, umgebung) * (1.0 - smoothstep(1.0 - u_band.y, 1.0 - u_band.x, umgebung)));
        // Zaghafte Reste werden eindeutig, die Kante selbst bleibt weich
        genau = smoothstep(0.5 - u_weichheit, 0.5 + u_weichheit, genau);
        q = mix(q, genau, u_kante);
    }
    // Rand zugeben oder wegnehmen: In der gemittelten Umgebung steigt der Umriss vom Rand aus
    // gleichmäßig an, eine andere Schwelle verschiebt ihn
    if (u_zugabe > 0.0) q = max(q, smoothstep(0.45, 0.55, umgebung + u_zugabe));
    if (u_zugabe < 0.0) q = min(q, smoothstep(0.45, 0.55, umgebung + u_zugabe));
    float vorher = texture(u_vorher, v_uv).r;
    vec2 tempo = texture(u_tempo, v_uv).rg;
    v_out = vec4(mix(vorher, q, q > vorher ? tempo.r : tempo.g), 0.0, 0.0, 1.0);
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

// Ein Zeichenziel: eine Textur (oder mehrere zugleich beschriebene) mit Rahmenpuffer, in einer Größe
function zielAnlegen(gl, breite, hoehe, intern, typ, { anzahl = 1, filter = gl.LINEAR } = {}) {
    const rahmen = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, rahmen);
    const texturen = Array.from({ length: anzahl }, (_, i) => {
        const textur = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, textur);
        gl.texImage2D(gl.TEXTURE_2D, 0, intern, breite, hoehe, 0, gl.RGBA, typ, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, textur, 0);
        return textur;
    });
    if (anzahl > 1) gl.drawBuffers(texturen.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { textur: texturen[0], texturen, rahmen, breite, hoehe };
}

function zielLoeschen(gl, { texturen, rahmen }) {
    gl.deleteFramebuffer(rahmen);
    for (const textur of texturen) gl.deleteTexture(textur);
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
    // Die Summen des geführten Filters brauchen mehr Stellen; wo es sie nicht gibt, dämpft
    // verfeinern() stärker
    const volleGenauigkeit = Boolean(gl.getExtension('EXT_color_buffer_float'));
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
    // Setzt ein Programm und seine Werte: Zahl, Wahr/Falsch, [x, y], [x, y, b, h], GANZ(n) oder eine Textur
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
            else if (Array.isArray(wert)) gl[`uniform${wert.length}fv`](stelle, wert);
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
    // Wo im Bild sie gilt und wie sie zu lesen ist (siehe alpha())
    let alphaBereich = [0, 0, 1, 1];
    let alphaBogen = [0, 1];
    // Das Kamerabild
    let bild = null;
    // So viele Bilder stecken schon im gemerkten Umriss
    let bilder = 0;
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
            const klein = (wahl) => zielAnlegen(gl, kleinBreite, kleinHoehe, intern, typ, wahl);
            ziele = {
                // Die feine Deckkraft in voller Größe: dieses Bild und das vorige
                deck: [zielAnlegen(gl, breite, hoehe, intern, typ), zielAnlegen(gl, breite, hoehe, intern, typ)],
                lese: zielAnlegen(gl, breite, hoehe, gl.RGBA8, gl.UNSIGNED_BYTE),
                // Ab hier im Viertel der Auflösung: das Kamerabild samt Deckkraft des Modells, was
                // sich daran bewegt hat, der gemerkte Umriss (jetzt und vorher), die Rechnung des
                // geführten Filters
                kleinbild: klein(),
                bewegung: zielAnlegen(gl, kleinBreite, kleinHoehe, intern, typ, { filter: gl.LINEAR_MIPMAP_LINEAR }),
                naehe: klein(),
                gedaechtnis: [klein({ anzahl: 2 }), klein({ anzahl: 2 })],
                momente: gleitkomma ? zielAnlegen(gl, kleinBreite, kleinHoehe, volleGenauigkeit ? gl.RGBA32F : intern, volleGenauigkeit ? gl.FLOAT : typ, { anzahl: 4, filter: gl.NEAREST }) : [],
                gerade: klein(),
                umgebung: klein(),
                // Schätzungen der Person und des alten Hintergrunds (Farbe samt Gewicht im vierten Kanal)
                personenFarbe: klein(),
                alterHintergrund: klein(),
                weich: klein(),
                zeile: klein(),
            };
            bilder = 0;
        },
        // Das neue Kamerabild: VideoFrame, Video-Element oder Zeichenblatt. Muss vor verfeinern stehen
        bild(quelle) {
            if (!bild) {
                bild = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, bild);
                // Ohne Filter-Einstellungen wäre die Textur unvollständig (keine Zwischenstufen) und läse sich schwarz
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            }
            // Bilder stammen mit oberster Zeile zuerst, die Grafikkarte zählt von unten: beim
            // Einladen drehen, dann stimmen Kamerabild, Zwischenbilder und Zeichenfläche überein
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.bindTexture(gl.TEXTURE_2D, bild);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, quelle);
        },
        // Die grobe Deckkraft des Modells (0 bis 1 je Pixel) in ihrer eigenen Auflösung.
        //   bereich:  [x, y, Breite, Höhe] des Ausschnitts, für den sie gilt (Anteile des Bilds,
        //             von oben links gezählt); außerhalb ist keine Person
        //   bogen:    [von, bis]: darunter sicher Hintergrund, darüber sicher Person
        alpha(werte, alphaBreite, alphaHoehe, { bereich = [0, 0, 1, 1], bogen = [0, 1] } = {}) {
            // Die Grafikkarte zählt die Zeilen von unten
            alphaBereich = [bereich[0], 1 - bereich[1] - bereich[3], bereich[2], bereich[3]];
            alphaBogen = bogen;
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
        //   umkreis:    halbe Fensterbreite des geführten Filters (Pixel an einem 1280 breiten Bild)
        //   ruhe:       Dämpfung, wo das Bild fast einfarbig ist (gegen Rauschen)
        //   kante:      Anteil des geführten Filters (0: nur das Modell)
        //   halten:     wie fest der gemerkte Umriss gilt, solange sich nichts bewegt (0 bis 1)
        //   reaktion:   ab dieser Farbänderung gilt eine Stelle als bewegt
        //   rauschen:   wie stark das mittlere Rauschen des Bilds diese Schwelle anhebt
        //   band:       [von, bis]: ab welchem Anteil Person in der Umgebung die genaue Kante gilt
        //   schutz:     wie stark mitten in der Person das Löschen gebremst wird (0 bis 1)
        //   zugabe:     Rand um die Person in Pixeln an einem 1280 breiten Bild (negativ: knapper)
        //   weichheit:  0,5 lässt die Kante weich, kleinere Werte machen sie hart
        verfeinern({ umkreis = 16, ruhe = 0.0015, kante = 1, halten = 0.95, reaktion = 0.01, rauschen = 0.5, band = [0.15, 0.4], schutz = 0.85, zugabe = 0, weichheit = 0.4 } = {}) {
            const { deck, kleinbild, bewegung, naehe, gedaechtnis, momente, gerade, umgebung, zeile } = ziele;
            const massstab = Math.max(breite, hoehe) / 1280 / 4;
            const modell = { u_alpha: alphaTextur, u_bereich: alphaBereich, u_bogen: alphaBogen };
            const naechster = 1 - deckIndex;
            const vorher = gedaechtnis[deckIndex].textur;
            const jetzt = gedaechtnis[naechster];
            einstellungen(KLEINBILD, { u_bild: bild, u_schritt: [1 / breite, 1 / hoehe], ...modell });
            zeichnen(kleinbild);
            // Was hat sich bewegt, hier und in der Nähe?
            einstellungen(BEWEGUNG, { u_klein: kleinbild.textur, u_gedaechtnis: vorher });
            zeichnen(bewegung);
            gl.bindTexture(gl.TEXTURE_2D, bewegung.textur);
            gl.generateMipmap(gl.TEXTURE_2D);
            const aenderung = { u_bewegung: bewegung.textur, u_reaktion: reaktion, u_rauschen: rauschen };
            einstellungen(NAEHE, { u_gedaechtnis: vorher, ...aenderung });
            zeichnen(naehe);
            kasten(naehe.textur, zeile, naehe, 20 * massstab);
            // Den gemerkten Umriss nachführen; die ersten Bilder werden gemittelt
            einstellungen(GEDAECHTNIS, { u_klein: kleinbild.textur, u_gedaechtnis: vorher, u_naehe: naehe.textur, u_ruhetempo: Math.max(0.01, 1 - halten), u_schutz: schutz, u_mindestens: 1 / (bilder + 1), ...aenderung });
            zeichnen(jetzt);
            // Die genaue Kante aus dem gemerkten Bild: darin ist das Rauschen schon gemittelt
            const anteil = gleitkomma ? kante : 0;
            const r = Math.max(1, Math.round(umkreis * massstab));
            if (anteil > 0) {
                einstellungen(MOMENTE, { u_quelle: jetzt.textur, u_radius: GANZ(r) });
                zeichnen(momente);
                const [mittel, gemischt, quadrat, rest] = momente.texturen;
                einstellungen(GERADE, { u_mittel: mittel, u_gemischt: gemischt, u_quadrat: quadrat, u_rest: rest, u_radius: GANZ(r), u_ruhe: volleGenauigkeit ? ruhe : Math.max(ruhe, 0.003) });
                zeichnen(gerade);
                kasten(gerade.textur, zeile, gerade, r);
            }
            // Ein Rand, breiter als das Fenster, braucht ein breiteres Fenster
            const weite = Math.max(r, Math.ceil(Math.abs(zugabe) * 1.25 * massstab));
            kasten(jetzt.textur, zeile, umgebung, weite);
            einstellungen(DECKKRAFT, {
                u_bild: bild,
                u_gerade: gerade.textur,
                u_umgebung: umgebung.textur,
                u_tempo: jetzt.texturen[1],
                u_vorher: deck[deckIndex].textur,
                u_kante: anteil,
                u_zugabe: (zugabe * massstab) / (2 * weite + 1),
                u_weichheit: weichheit,
                u_band: band,
                ...modell,
            });
            zeichnen(deck[naechster]);
            deckIndex = naechster;
            bilder += 1;
        },
        // Setzt die feine Deckkraft vor einen Hintergrund und zeichnet auf die Zeichenfläche:
        // { weich: Radius in Pixeln eines 720-Zeilen-Bilds } für den Weichzeichner,
        // { bildQuelle, neu } für ein Bild (es muss die Größe der Zeichenfläche haben; neu: es
        // hat sich geändert und wird neu eingeladen). Nichts davon: das Kamerabild unverändert
        zusammensetzen({ weich = 0, bildQuelle = null, neu = false } = {}) {
            const { zeile, personenFarbe, alterHintergrund, weich: weichZiel, deck } = ziele;
            const massstab = Math.max(breite, hoehe) / 720 / 4;
            const schritt = [1 / breite, 1 / hoehe];
            // Die Farbe der Person aus dem sicheren Inneren (nach der feinen Deckkraft)
            einstellungen(GEWICHT, { u_bild: bild, u_deck: deck[deckIndex].textur, u_person: GANZ(1), u_schritt: schritt });
            zeichnen(personenFarbe);
            kasten(personenFarbe.textur, zeile, personenFarbe, 5 * massstab);
            // Der alte Hintergrund (nach der feinen Deckkraft): zum Entmischen der Randpixel
            einstellungen(GEWICHT, { u_bild: bild, u_deck: deck[deckIndex].textur, u_person: GANZ(0), u_schritt: schritt });
            zeichnen(alterHintergrund);
            kasten(alterHintergrund.textur, zeile, alterHintergrund, 4 * massstab);
            let hintergrund = null;
            let gewichtet = false;
            if (weich > 0) {
                // Der Hintergrund ohne Person, weichgezeichnet. Zwei Weichzeichner übereinander
                // ergeben zusammen einen breiten (an 720 Zeilen: rund 11 Pixel Streuung)
                const r = weich * massstab;
                kasten(alterHintergrund.textur, zeile, weichZiel, r);
                kasten(weichZiel.textur, zeile, weichZiel, r);
                hintergrund = weichZiel.textur;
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
                u_bild: bild,
                u_deck: deck[deckIndex].textur,
                u_personenFarbe: personenFarbe.textur,
                u_alterHintergrund: alterHintergrund.textur,
                u_hintergrund: hintergrund,
                u_hintergrundGewichtet: GANZ(gewichtet),
            });
            zeichnen(null);
        },
        // Zeichnet ein schon fertiges Bild (von einer fertigen Lösung) auf die Zeichenfläche
        zeigen(quelle) {
            this.bild(quelle);
            einstellungen(KOPIEREN, { u_quelle: bild });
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
            if (bild) gl.deleteTexture(bild);
            bild = null;
            gl.deleteTexture(hintergrundTextur);
            hintergrundQuelle = null;
            for (const { programm: p } of programme.values()) gl.deleteProgram(p);
            programme.clear();
            gl.deleteVertexArray(feld);
            bilder = 0;
        },
    };
}
