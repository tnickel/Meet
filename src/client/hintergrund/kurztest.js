// Schätzt die Rechengeschwindigkeit einer Grafikkarte (WebGPU) in wenigen Millisekunden, ohne
// die großen Dateien der Erkennung geladen zu haben. Sie liefert GFLOP/s (Milliarden
// Rechenschritte je Sekunde) in dieser einen Aufgabe; sie dient nur zum Vergleich mit den
// Schwellen der Stufenwahl und ist keine Leistungsangabe im allgemeinen Sinn.

const CODE = `
struct Speicher { werte: array<f32>, };
@group(0) @binding(0) var<storage, read_write> speicher: Speicher;

@compute @workgroup_size(64)
fn rechnen(@builtin(global_invocation_id) nr: vec3u, @builtin(workgroup_id) gruppe: vec3u) {
    var a = vec4<f32>(f32(nr.x) * 0.000001, 0.5, 0.25, 2.0);
    // 1024 Schritte, jeder vom vorigen abhängig: die Karte kann keinen überspringen oder
    // zusammenlegen. Je Schritt vier Multiplikationen und vier Additionen
    for (var i = 0u; i < 1024u; i++) {
        a = a * 1.0000001192092896 + a * 0.0000001192092896;
    }
    if (nr.x == 0u) {
        speicher.werte[gruppe.x] = a.x + a.y + a.z + a.w;
    }
}`;

// Rechenschritte je Arbeitsgruppe (64 Fäden · 1024 Schritte · 8 Rechnungen)
const SCHRITTE_PRO_GRUPPE = 64 * 1024 * 8;
// Arbeitsgruppen je Runde; die letzte Runde ist die Obergrenze vieler Karten in einer Richtung
const RUNDEN = [512, 4096, 32768, 65535];
// So lange soll eine Runde mindestens rechnen (Millisekunden), sonst kommt die nächste
const MINDEST_MS = 12;

// Liefert GFLOP/s, oder null, wenn die Karte den Test nicht bestehen kann
export async function messeGrafikkarte(device) {
    const modul = device.createShaderModule({ code: CODE });
    // Übersetzen und warten: bei einem Treiberfehler wird abgelehnt statt stillschweigend ungültig
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: modul, entryPoint: 'rechnen' } }).catch(() => null);
    if (!pipeline) return null;
    const puffer = device.createBuffer({ size: 4 * Math.max(...RUNDEN), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const bindung = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: puffer } }] });
    let ergebnis = null;
    for (const gruppen of RUNDEN) {
        // Mehrere Durchläufe in einem Auftrag: der Festpreis des Auftrags fällt weniger ins Gewicht
        const durchgaenge = 4;
        const encoder = device.createCommandEncoder();
        for (let i = 0; i < durchgaenge; i += 1) {
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindung);
            pass.dispatchWorkgroups(gruppen);
            pass.end();
        }
        const anfang = performance.now();
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        const ms = performance.now() - anfang;
        ergebnis = (gruppen * SCHRITTE_PRO_GRUPPE * durchgaenge) / ms / 1e6;
        if (ms >= MINDEST_MS) break;
    }
    puffer.destroy();
    return ergebnis;
}
