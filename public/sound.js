/* ============================================================
   Vibe OS — sounds (Web Audio, no files)
   A dreamy synth-pad chord sweep evoking the classic 95 boot chime.
   ============================================================ */

const VibeSound = (() => {
  let ctx = null;

  function ac() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function tone(freq, start, dur, peak, type, dest) {
    const a = ac();
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, a.currentTime + start);
    gain.gain.exponentialRampToValueAtTime(peak, a.currentTime + start + 0.35);
    gain.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + start + dur);
    osc.connect(gain).connect(dest);
    osc.start(a.currentTime + start);
    osc.stop(a.currentTime + start + dur + 0.1);
  }

  /** The boot chime: lush Db-major-ish pad with a sparkle on top. */
  function startup() {
    const a = ac();
    const master = a.createGain();
    master.gain.value = 0.5;
    const comp = a.createDynamicsCompressor();
    master.connect(comp).connect(a.destination);

    // Pad chord (Db maj add9-ish), staggered swells
    const pad = [
      [138.59, 0.00, 5.5, 0.16], // Db3
      [207.65, 0.05, 5.5, 0.14], // Ab3
      [277.18, 0.10, 5.2, 0.13], // Db4
      [349.23, 0.15, 5.0, 0.11], // F4
      [415.30, 0.20, 4.8, 0.10], // Ab4
      [622.25, 0.30, 4.5, 0.07], // Eb5 (the 9)
    ];
    for (const [f, s, d, p] of pad) {
      tone(f, s, d, p, "triangle", master);
      tone(f * 1.003, s, d, p * 0.5, "sine", master); // slow-beat detune shimmer
    }

    // Bell sparkles descending in, like the classic motif
    const bells = [
      [1108.73, 0.15], // Db6
      [830.61, 0.55],  // Ab5
      [932.33, 1.05],  // Bb5
      [698.46, 1.55],  // F5
    ];
    for (const [f, s] of bells) tone(f, s, 2.6, 0.09, "sine", master);
  }

  /** Tiny UI blips */
  function click() {
    const a = ac();
    const master = a.createGain();
    master.gain.value = 0.15;
    master.connect(a.destination);
    tone(880, 0, 0.08, 0.4, "square", master);
  }

  function ding() {
    const a = ac();
    const master = a.createGain();
    master.gain.value = 0.25;
    master.connect(a.destination);
    tone(987.77, 0, 0.7, 0.3, "sine", master);
    tone(1479.98, 0.02, 0.6, 0.15, "sine", master);
  }

  return { startup, click, ding };
})();
