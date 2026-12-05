/**
 * audio_engine.js — Shared-clock Web Audio synthesized acoustic piano & metronome.
 *
 * Clearly labelled synthesized piano fallback (no external audio CDNs or paid samples required):
 * - Warm multi-harmonic acoustic-style envelope (fundamental + 2nd/3rd/4th partials + soft hammer attack)
 * - Pitch-preserving speed changes (frequency depends solely on MIDI pitch, never playback rate)
 * - Distinguishes physical key release vs pedal sustain end time
 * - Clean voice cancellation on pause, seek, speed change, or A–B loop wrap (zero hanging notes)
 * - Safari/iPad AudioContext tap-unlock and interruption recovery
 */
(function (global) {
  "use strict";

  // Measured against the lower octaves of the same Salamander recordings.
  // C8 is almost a semitone sharp. Correct the sample rate while retaining the piano attack.
  const TREBLE_TUNING_CENTS = new Map([
    [96, 13], [99, 8], [102, 15], [105, 29], [108, 92],
  ]);

  function midiToFreq(midi) {
    return 440.0 * Math.pow(2, (midi - 69) / 12);
  }

  class PianoAudioEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.compressor = null;
      this.noiseBuffer = null;
      this.volume = 0.78;
      this.activeVoices = new Set();
      this.unlocked = false;
      this.onInterrupted = null;
      this.soundLabel = "Synthesized Acoustic Piano (Web Audio)";
      this.samples = null;          // Map midi -> AudioBuffer once loaded
      this._samplesLoading = false;
    }

    /**
     * Load the Salamander Grand Piano samples (CC-BY 3.0, web/audio/salamander/).
     * One recording every 3 semitones from A0 (21) to C8 (108). Other keys transpose
     * the nearest recording by one semitone, with tuning corrections in the treble.
     * While samples are unavailable, playback uses the synthesized piano.
     */
    async loadSamples(baseUrl = "audio/salamander/") {
      if (this._samplesLoading || this.samples) return;
      this._samplesLoading = true;
      const ctx = this.ensureContext();
      const names = ["A", "C", "Ds", "Fs"];
      const samples = new Map();
      try {
        // Keep simultaneous requests below the local server's connection backlog.
        for (let first = 0; first < 30; first += 4) {
          const batch = [];
          for (let i = first; i < Math.min(first + 4, 30); i++) {
            const midi = 21 + 3 * i;
            const name = names[i % 4] + Math.floor((midi - 12) / 12);
            batch.push((async () => {
              const response = await fetch(baseUrl + name + ".mp3");
              if (!response.ok) throw new Error(name);
              const bytes = await response.arrayBuffer();
              const buffer = await new Promise((resolve, reject) => ctx.decodeAudioData(bytes, resolve, reject));
              samples.set(midi, buffer);
            })());
          }
          const results = await Promise.allSettled(batch);
          if (results.some(result => result.status === "rejected")) return;
        }
        this.samples = samples;
        this.soundLabel = "Salamander Grand Piano samples (CC-BY 3.0, Alexander Holm)";
      } finally {
        this._samplesLoading = false; // If a batch failed, keep the synth and retry on the next tap.
      }
    }

    _scheduleSample(midi, velocity, t0, dur) {
      const ctx = this.ctx;
      const base = 21 + 3 * Math.round((midi - 21) / 3);
      const buf = this.samples.get(Math.min(108, Math.max(21, base)));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const tuningCents = TREBLE_TUNING_CENTS.get(base) || 0;
      const rate = Math.pow(2, ((midi - base) * 100 - tuningCents) / 1200);
      src.playbackRate.setValueAtTime(rate, t0);
      const velNorm = Math.max(0.15, Math.min(1.0, (velocity || 80) / 110));
      const peak = 0.55 * velNorm * velNorm + 0.1;
      const tRelease = t0 + dur;
      const tail = midi < 48 ? 0.45 : 0.3;
      const tStop = Math.min(t0 + buf.duration / rate, tRelease + tail + 0.05);
      const env = ctx.createGain();
      env.gain.setValueAtTime(peak, t0);
      env.gain.setValueAtTime(peak, tRelease);
      env.gain.exponentialRampToValueAtTime(0.0001, tRelease + tail);
      src.connect(env);
      env.connect(this.compressor);
      src.start(t0);
      src.stop(Math.max(t0 + 0.05, tStop));
      const voice = { env, oscs: [src], noiseSrc: null, tStop };
      this.activeVoices.add(voice);
      src.onended = () => {
        this.activeVoices.delete(voice);
        try { env.disconnect(); } catch (_) {}
      };
      return voice;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("Web Audio API is not supported in this browser.");
        }
        this.ctx = new AudioCtx();
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -14;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 4;
        this.compressor.attack.value = 0.004;
        this.compressor.release.value = 0.12;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.volume;

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        // Pre-build short soft-hammer noise buffer (25ms)
        const sr = this.ctx.sampleRate;
        const len = Math.max(1, Math.floor(sr * 0.025));
        this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < len; i++) {
          data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.006));
        }

        // Handle Safari interruptions (e.g., switching apps or Siri overlay on iPad)
        this.ctx.addEventListener("statechange", () => {
          if (!this.ctx) return;
          if (this.ctx.state === "running") {
            this.unlocked = true;
          } else if (this.ctx.state === "interrupted" && typeof this.onInterrupted === "function") {
            this.onInterrupted();
          }
        });
      }
      return this.ctx;
    }

    async unlock() {
      const ctx = this.ensureContext();
      if (ctx.state === "suspended" || ctx.state === "interrupted") {
        try {
          await ctx.resume();
        } catch (_) {
          // Will retry on next user gesture
        }
      }
      // Play a silent 1-sample buffer to satisfy strict iOS Safari audio unlock
      if (!this.unlocked) {
        try {
          const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);
          src.start(0);
          this.unlocked = (ctx.state === "running");
        } catch (_) {}
      }
      this.loadSamples();
      return ctx.state === "running";
    }

    get now() {
      if (!this.ctx) return performance.now() / 1000;
      return this.ctx.currentTime;
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, Number(v)));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
      }
    }

    /**
     * Schedule a single piano note on the shared AudioContext clock.
     * @param {number} midi         MIDI pitch 21..108
     * @param {number} velocity     1..127
     * @param {number} startAt      AudioContext time (seconds)
     * @param {number} soundDurSec  Effective sounding duration in real wall-clock seconds (accounts for speed & pedal sustain)
     */
    scheduleNote(midi, velocity, startAt, soundDurSec) {
      const ctx = this.ensureContext();
      if (ctx.state === "suspended" || ctx.state === "interrupted") {
        ctx.resume().catch(() => {});
      }

      const t0 = Math.max(ctx.currentTime + 0.002, startAt);
      const dur = Math.max(0.06, soundDurSec);
      if (this.samples) return this._scheduleSample(midi, velocity, t0, dur);
      const tRelease = t0 + dur;
      const tailSec = midi < 48 ? 0.34 : 0.22;
      const tStop = tRelease + tailSec + 0.03;

      const freq = midiToFreq(midi);
      const velNorm = Math.max(0.18, Math.min(1.0, (velocity || 80) / 110));
      // Gentle bass attenuation so chords stay balanced
      const regGain = midi < 48 ? 0.24 : (midi > 78 ? 0.19 : 0.22);
      const peakGain = velNorm * regGain;

      // Envelope gain node
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peakGain, t0 + 0.009);
      // Natural acoustic piano decay while held
      const decayTau = midi < 48 ? 2.6 : (midi > 76 ? 1.1 : 1.75);
      const holdLevel = Math.max(peakGain * 0.18, peakGain * Math.exp(-dur / decayTau));
      env.gain.exponentialRampToValueAtTime(Math.max(0.0005, holdLevel), tRelease);
      // Key damper release
      env.gain.exponentialRampToValueAtTime(0.0001, tRelease + tailSec);

      // Warm lowpass tone filter that opens on hammer strike and mellows over sustain
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      const brightHz = Math.min(9500, freq * (midi < 50 ? 6.5 : 5.0) * (0.7 + 0.5 * velNorm));
      const warmHz = Math.min(3200, Math.max(600, freq * 2.2));
      filter.frequency.setValueAtTime(brightHz, t0);
      filter.frequency.exponentialRampToValueAtTime(warmHz, t0 + Math.min(0.65, dur));
      filter.Q.value = 0.7;

      filter.connect(env);

      const oscs = [];
      // Harmonic partials mimicking acoustic piano strings (slight detuning for warmth)
      const partials = [
        { mult: 1.0, type: "triangle", gain: 0.72, detune: 0 },
        { mult: 1.0, type: "sine",     gain: 0.36, detune: 2.2 },
        { mult: 2.0, type: "sine",     gain: 0.24, detune: -1.5 },
        { mult: 3.0, type: "sine",     gain: 0.10, detune: 1.0 },
      ];
      if (midi < 56) {
        partials.push({ mult: 4.0, type: "sine", gain: 0.06, detune: 0 });
      }

      for (const p of partials) {
        const f = freq * p.mult;
        if (f > ctx.sampleRate * 0.45) continue;
        const osc = ctx.createOscillator();
        const pg = ctx.createGain();
        osc.type = p.type;
        osc.frequency.setValueAtTime(f, t0);
        if (p.detune) osc.detune.setValueAtTime(p.detune, t0);
        pg.gain.setValueAtTime(p.gain, t0);
        osc.connect(pg);
        pg.connect(filter);
        osc.start(t0);
        osc.stop(tStop);
        oscs.push(osc);
      }

      // Soft felt hammer transient routed through master voice gate so stopAll() silences future clicks too
      const voiceGate = ctx.createGain();
      voiceGate.gain.setValueAtTime(1.0, t0);
      env.connect(voiceGate);
      voiceGate.connect(this.compressor);

      let noiseSrc = null;
      if (this.noiseBuffer) {
        noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(Math.min(4200, Math.max(900, freq * 3.2)), t0);
        bp.Q.value = 1.4;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(peakGain * 0.22, t0);
        ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.022);
        noiseSrc.connect(bp);
        bp.connect(ng);
        ng.connect(voiceGate);
        noiseSrc.start(t0);
        noiseSrc.stop(t0 + 0.028);
      }

      const voice = { env: voiceGate, oscs, noiseSrc, tStop };
      this.activeVoices.add(voice);

      const primary = oscs[0];
      if (primary) {
        primary.onended = () => {
          this.activeVoices.delete(voice);
          try { voiceGate.disconnect(); env.disconnect(); filter.disconnect(); } catch (_) {}
        };
      }
      return voice;
    }

    playImmediate(midi, velocity = 84, durSec = 0.65) {
      const ctx = this.ensureContext();
      return this.scheduleNote(midi, velocity, ctx.currentTime + 0.004, durSec);
    }

    scheduleClick(startAt, accented = false) {
      const ctx = this.ensureContext();
      if (ctx.state === "suspended" || ctx.state === "interrupted") {
        ctx.resume().catch(() => {});
      }
      const t0 = Math.max(ctx.currentTime + 0.002, startAt);
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(accented ? 1320 : 880, t0);
      osc.frequency.exponentialRampToValueAtTime(accented ? 660 : 440, t0 + 0.032);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(accented ? 0.28 : 0.16, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.055);
      const voice = { env: g, oscs: [osc], noiseSrc: null, tStop: t0 + 0.055 };
      this.activeVoices.add(voice);
      osc.onended = () => {
        this.activeVoices.delete(voice);
        try { g.disconnect(); } catch (_) {}
      };
    }

    stopAll() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      for (const v of Array.from(this.activeVoices)) {
        try {
          v.env.gain.cancelScheduledValues(now);
          v.env.gain.setValueAtTime(Math.max(0.0001, v.env.gain.value || 0.0001), now);
          v.env.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
          for (const osc of v.oscs) {
            try { osc.stop(now + 0.04); } catch (_) {}
          }
          if (v.noiseSrc) {
            try { v.noiseSrc.stop(now + 0.04); } catch (_) {}
          }
          // Guarantee clean disconnect even if Safari throws InvalidStateError on second stop()
          setTimeout(() => {
            try { v.env.disconnect(); } catch (_) {}
          }, 55);
        } catch (_) {}
        this.activeVoices.delete(v);
      }
    }
  }

  global.PianoAudioEngine = PianoAudioEngine;
})(typeof window !== "undefined" ? window : globalThis);
