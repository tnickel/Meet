// Hintergrund hinter der eigenen Person: Weichzeichner oder ein Hintergrundbild. Der Browser
// der jeweiligen Person erkennt sie vor der Kamera und ersetzt dahinter alles; die anderen
// erhalten einfach das fertige Videosignal.
//
// Dieser Ordner wird als eigenes Bündel gebaut (public/js/hintergrund.bundle.js) und erst
// geladen, wenn jemand einen Hintergrund wählt:
//   index.js        Einstieg: die Erkennung in der Form, die LiveKit erwartet
//   transformer.js  die Verarbeitungskette Bild für Bild und die Wahl der Stufe
//   stufe.js        welche Erkennung dieser Rechner schafft (reine Logik, im Node prüfbar)
//   kurztest.js     misst die Grafikkarte, ohne die großen Dateien zu laden
//   modnet.js       Erkennung mit MODNet auf einer starken Grafikkarte (WebGPU), am genauesten
//   mediapipe.js    Erkennung mit MediaPipe: großes Modell auf jeder Grafikkarte, kleines auf
//                   dem Prozessor, das läuft überall
//   verfeinerung.js genaue Kante, Zeitglättung, Entmischen, Zusammensetzen (WebGL2)
//
// Die Modelle und die Rechenbibliotheken liegen auf dem eigenen Server statt bei einem CDN
// (public/hintergrund). Die Dateien kopiert scripts/build-client.js dorthin.

import { ProcessorWrapper } from '@livekit/track-processors';
import { createProcessor } from './transformer.js';

// options: { mode: 'background-blur', blurRadius } oder
//          { mode: 'virtual-background', imagePath }
export function createBackgroundProcessor(options) {
    // Die Anzeige prüft das schon (isBackgroundSupported in background.js); hier nur zur Sicherheit
    const context = document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    if (!context || !ProcessorWrapper.isSupported) throw new Error('Die Hintergrund-Erkennung kann dieser Browser nicht ausführen.');
    return createProcessor(options);
}
