/**
 * keyboard_geom.js — Exact mirror of python/piano_core.py keyboard geometry & pitch mapping.
 * Tested for numerical parity against Python in python/test_pipeline.py.
 */
(function (global) {
  "use strict";

  const RANGE_61 = [36, 96];   // C2 .. C7 inclusive
  const RANGE_88 = [21, 108];  // A0 .. C8 inclusive

  const NOTE_NAMES_SHARP = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  const NOTE_NAMES_FLAT  = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];
  const IS_BLACK_SET = new Set([1, 3, 6, 8, 10]);

  const BLACK_KEY_OFFSET_FRAC = {
    1: -0.04,
    3: +0.04,
    6: -0.05,
    8: 0.00,
    10: +0.05,
  };
  const BLACK_KEY_WIDTH_RATIO = 0.62;
  const BLACK_KEY_HEIGHT_RATIO = 0.62;

  function isBlackKey(midi) {
    return IS_BLACK_SET.has(((midi % 12) + 12) % 12);
  }

  function midiToPitchName(midi, preferFlats = true) {
    const octave = Math.floor(midi / 12) - 1;
    const pc = ((midi % 12) + 12) % 12;
    return (preferFlats ? NOTE_NAMES_FLAT[pc] : NOTE_NAMES_SHARP[pc]) + String(octave);
  }

  function chooseKeyboardRange(minMidi, maxMidi, prefer61 = true) {
    if (prefer61 && minMidi >= RANGE_61[0] && maxMidi <= RANGE_61[1]) {
      return [RANGE_61[0], RANGE_61[1]];
    }
    return [RANGE_88[0], RANGE_88[1]];
  }

  function buildKeyboardLayout(startMidi = RANGE_61[0], endMidi = RANGE_61[1]) {
    const whiteMidis = [];
    for (let m = startMidi; m <= endMidi; m++) {
      if (!isBlackKey(m)) whiteMidis.push(m);
    }
    const whiteCount = whiteMidis.length;
    const whiteSlot = new Map();
    whiteMidis.forEach((m, i) => whiteSlot.set(m, i));

    const keys = [];
    const byMidi = new Map();

    // White keys
    for (let m = startMidi; m <= endMidi; m++) {
      if (!isBlackKey(m)) {
        const slot = whiteSlot.get(m);
        const item = {
          midi: m,
          isBlack: false,
          x: slot,
          width: 1.0,
          center: slot + 0.5,
          whiteIndex: slot,
        };
        keys.push(item);
        byMidi.set(m, item);
      }
    }

    // Black keys
    for (let m = startMidi; m <= endMidi; m++) {
      if (isBlackKey(m)) {
        const pc = m % 12;
        let boundary;
        if (whiteSlot.has(m - 1)) {
          boundary = whiteSlot.get(m - 1) + 1;
        } else if (whiteSlot.has(m + 1)) {
          boundary = whiteSlot.get(m + 1);
        } else {
          throw new Error("Orphan black key at MIDI " + m);
        }
        const center = boundary + BLACK_KEY_OFFSET_FRAC[pc];
        const w = BLACK_KEY_WIDTH_RATIO;
        const item = {
          midi: m,
          isBlack: true,
          x: center - w / 2.0,
          width: w,
          center: center,
          whiteIndex: null,
        };
        keys.push(item);
        byMidi.set(m, item);
      }
    }

    return {
      startMidi,
      endMidi,
      whiteCount,
      totalUnits: whiteCount,
      keys,
      byMidi,
    };
  }

  function groupOnsetEvents(notes, toleranceSec = 0.015) {
    const sorted = [...notes].sort((a, b) => (a.start_sec - b.start_sec) || (a.midi - b.midi));
    const events = [];
    for (const n of sorted) {
      if (events.length === 0 || Math.abs(n.start_sec - events[events.length - 1].timeSec) > toleranceSec) {
        events.push({
          index: events.length,
          timeSec: n.start_sec,
          beat: n.start_beat || 0,
          measure: n.measure || 1,
          phraseId: n.phrase_id || "P1",
          notes: [n],
        });
      } else {
        events[events.length - 1].notes.push(n);
      }
    }
    return events;
  }

  global.PianoGeom = {
    RANGE_61,
    RANGE_88,
    BLACK_KEY_OFFSET_FRAC,
    BLACK_KEY_WIDTH_RATIO,
    BLACK_KEY_HEIGHT_RATIO,
    isBlackKey,
    midiToPitchName,
    chooseKeyboardRange,
    buildKeyboardLayout,
    groupOnsetEvents,
  };
})(typeof window !== "undefined" ? window : globalThis);
