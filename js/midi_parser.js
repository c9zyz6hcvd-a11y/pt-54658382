/**
 * midi_parser.js — Client-side Standard MIDI File (.mid) importer & phrase-aware beginner fingering.
 * Lets Duncan import any legitimate .mid or exported .json directly in Safari on iPad or Mac.
 */
(function (global) {
  "use strict";

  const Geom = global.PianoGeom;

  function readVLQ(bytes, posObj) {
    let val = 0;
    while (true) {
      const b = bytes[posObj.pos++];
      val = (val << 7) | (b & 0x7F);
      if (!(b & 0x80)) break;
    }
    return val;
  }

  function assignChordFingers(midisSorted, hand) {
    const n = midisSorted.length;
    if (n === 1) return [3];
    if (n >= 5) return (hand === "right" ? [1, 2, 3, 4, 5] : [5, 4, 3, 2, 1]).slice(0, n);
    const span = midisSorted[n - 1] - midisSorted[0];
    if (hand === "right") {
      if (n === 2) {
        if (span <= 2) return Geom.isBlackKey(midisSorted[0]) ? [2, 3] : [1, 2];
        if (span <= 4) return Geom.isBlackKey(midisSorted[0]) ? [2, 4] : [1, 3];
        if (span <= 6) return Geom.isBlackKey(midisSorted[0]) ? [2, 5] : [1, 4];
        return [1, 5];
      }
      if (n === 3) return (midisSorted[1] - midisSorted[0] <= 4 && midisSorted[2] - midisSorted[1] >= 4) ? [1, 2, 5] : [1, 3, 5];
      return [1, 2, 3, 5];
    } else {
      if (n === 2) {
        if (span <= 2) return Geom.isBlackKey(midisSorted[1]) ? [3, 2] : [2, 1];
        if (span <= 4) return Geom.isBlackKey(midisSorted[1]) ? [4, 2] : [3, 1];
        if (span <= 6) return Geom.isBlackKey(midisSorted[1]) ? [5, 2] : [4, 1];
        return [5, 1];
      }
      if (n === 3) return (midisSorted[2] - midisSorted[1] <= 4 && midisSorted[1] - midisSorted[0] >= 4) ? [5, 2, 1] : [5, 3, 1];
      return [5, 3, 2, 1];
    }
  }

  function handAnchor(midi, finger, hand) {
    return hand === "right" ? midi + (3 - finger) * 1.85 : midi + (finger - 3) * 1.85;
  }

  function snapshotHand(anchor, key) {
    const { midi: anchorMidi, finger: anchorFinger, hand } = anchor;
    const { prefer_flats: preferFlats = false, fifths = -3 } = key;
    const tonicPc = (((fifths * 7) % 12) + 12) % 12;
    const scalePcs = new Set([0, 2, 4, 5, 7, 9, 11].map(iv => (tonicPc + iv) % 12));
    const scaleMidis = [];
    for (let m = 21; m <= 108; m++) if (scalePcs.has(m % 12)) scaleMidis.push(m);
    let bestIdx = 0;
    for (let i = 1; i < scaleMidis.length; i++) {
      if (Math.abs(scaleMidis[i] - anchorMidi) < Math.abs(scaleMidis[bestIdx] - anchorMidi)) bestIdx = i;
    }
    const fingers = {};
    for (let f = 1; f <= 5; f++) {
      const stepDelta = hand === "right" ? (f - anchorFinger) : (anchorFinger - f);
      const idx = Math.max(0, Math.min(scaleMidis.length - 1, bestIdx + stepDelta));
      const m = f === anchorFinger ? anchorMidi : scaleMidis[idx];
      const pitch = f === anchorFinger ? anchor.pitch : Geom.midiToPitchName(m, preferFlats);
      fingers[String(f)] = { midi: m, pitch };
    }
    return { hand, center_midi: fingers["3"].midi, fingers };
  }

  const NAT_DIST = {
    "1-2": 3, "1-3": 5, "1-4": 7, "1-5": 9,
    "2-3": 2, "2-4": 4, "2-5": 6,
    "3-4": 2, "3-5": 4, "4-5": 2,
  };
  function natDist(f1, f2) {
    if (f1 === f2) return 0;
    const a = Math.min(f1, f2), b = Math.max(f1, f2);
    return NAT_DIST[`${a}-${b}`] || 2;
  }

  function assignClientFingering(dataset, overwrite = false) {
    const preferFlats = Boolean(dataset.key_signature && dataset.key_signature.prefer_flats);
    const byPhrase = new Map();
    for (const n of dataset.notes) {
      if (!byPhrase.has(n.phrase_id)) byPhrase.set(n.phrase_id, []);
      byPhrase.get(n.phrase_id).push(n);
    }

    for (const p of dataset.phrases) {
      const pNotes = byPhrase.get(p.id) || [];
      for (const hand of ["left", "right"]) {
        const hNotes = pNotes.filter(n => n.hand === hand).sort((a, b) => a.start_sec - b.start_sec || a.midi - b.midi);
        if (!hNotes.length) continue;
        const clusters = [];
        for (const n of hNotes) {
          if (!clusters.length || Math.abs(n.start_sec - clusters[clusters.length - 1][0].start_sec) > 0.015) {
            clusters.push([n]);
          } else {
            clusters[clusters.length - 1].push(n);
          }
        }
        const sortedM = hNotes.map(n => n.midi).sort((a, b) => a - b);
        const anchor = sortedM[Math.floor(sortedM.length / 2)];
        const states = clusters.map(cl => {
          cl.sort((a, b) => a.midi - b.midi);
          const locked = !overwrite && cl.every(n => (n.fingering_status === "teacher_verified" || n.fingering_status === "user_edited") && n.finger);
          if (locked) return [cl.map(n => n.finger)];
          if (cl.length === 1) return [[1], [2], [3], [4], [5]];
          return [assignChordFingers(cl.map(n => n.midi), hand)];
        });

        // Simple Viterbi DP matching Python fingering.py
        const dp = [];
        const par = [];
        dp.push(states[0].map(st => {
          let c = 0;
          if (clusters[0].length === 1) {
            const m0 = clusters[0][0].midi, f0 = st[0];
            if (Geom.isBlackKey(m0) && f0 === 1) c += 3.8;
            else if (Geom.isBlackKey(m0) && f0 === 5) c += 1.6;
            c += Math.abs(handAnchor(m0, f0, hand) - anchor) * 0.45;
          }
          return c;
        }));
        par.push(states[0].map(() => -1));

        for (let t = 1; t < clusters.length; t++) {
          const prevCl = clusters[t - 1], currCl = clusters[t];
          const pIdx = hand === "right" ? prevCl.length - 1 : 0;
          const cIdx = hand === "right" ? currCl.length - 1 : 0;
          const nextM = t + 1 < clusters.length ? clusters[t + 1][0].midi : null;
          const costs = [];
          const backs = [];
          for (let si = 0; si < states[t].length; si++) {
            const st = states[t][si];
            const cm = currCl[cIdx].midi, cf = st[cIdx];
            let best = 1e18, bestPi = 0;
            for (let pi = 0; pi < states[t - 1].length; pi++) {
              const pst = states[t - 1][pi];
              const pm = prevCl[pIdx].midi, pf = pst[pIdx];
              const diff = cm - pm;
              const fDelta = hand === "right" ? (cf - pf) : (pf - cf);
              let tr = 0;
              if (diff === 0) {
                tr += (cf === pf) ? 0 : 3.2;
              } else {
                if (cf === pf) tr += 6.2;
                if ((diff > 0 && fDelta < 0) || (diff < 0 && fDelta > 0)) {
                  const thumbPass = (cf === 1 && pf >= 2 && pf <= 4) || (pf === 1 && cf >= 2 && cf <= 4);
                  tr += (thumbPass && Math.abs(diff) <= 3) ? 2.2 : (8.0 + Math.abs(diff) * 0.5);
                } else {
                  const nat = natDist(pf, cf);
                  const stretch = Math.abs(diff) - nat;
                  if (stretch > 0) tr += stretch * ((pf !== 1 && cf !== 1) ? 1.9 : 1.1);
                  else if (stretch < -1.0) tr += Math.abs(stretch + 1.0) * 1.4;
                }
              }
              if (Geom.isBlackKey(cm)) tr += (cf === 1 ? 3.8 : (cf === 5 ? 1.6 : -0.4));
              tr += Math.abs(handAnchor(cm, cf, hand) - anchor) * 0.14;
              if (nextM !== null) {
                const nd = nextM - cm;
                if (hand === "right" && nd > 0 && cf === 5) tr += 2.6;
                if (hand === "right" && nd < 0 && cf === 1) tr += 2.2;
                if (hand === "left" && nd > 0 && cf === 1) tr += 2.2;
                if (hand === "left" && nd < 0 && cf === 5) tr += 2.6;
              }
              const tot = dp[t - 1][pi] + tr;
              if (tot < best) { best = tot; bestPi = pi; }
            }
            costs.push(best);
            backs.push(bestPi);
          }
          dp.push(costs);
          par.push(backs);
        }

        let bestIdx = 0;
        for (let i = 1; i < dp[dp.length - 1].length; i++) {
          if (dp[dp.length - 1][i] < dp[dp.length - 1][bestIdx]) bestIdx = i;
        }
        const chosen = new Array(clusters.length);
        for (let t = clusters.length - 1; t >= 0; t--) {
          chosen[t] = states[t][bestIdx];
          bestIdx = par[t][bestIdx];
        }
        for (let t = 0; t < clusters.length; t++) {
          for (let j = 0; j < clusters[t].length; j++) {
            const n = clusters[t][j];
            if (overwrite || (n.fingering_status !== "teacher_verified" && n.fingering_status !== "user_edited")) {
              n.finger = chosen[t][j];
              n.fingering_status = "suggested";
            }
          }
        }
      }
    }

    // Recompute shifts & starting positions
    recomputeShiftsAndStarts(dataset, overwrite);
    return dataset;
  }

  function recomputeShiftsAndStarts(dataset, overwrite = false) {
    const defaultKey = dataset.key_signature || {};
    const keys = new Map(dataset.measures.map(m => [m.measure, m.key_signature || defaultKey]));
    for (const hand of ["left", "right"]) {
      const hNotes = dataset.notes.filter(n => n.hand === hand).sort((a, b) => a.start_sec - b.start_sec || a.midi - b.midi);
      const clusters = [];
      for (const n of hNotes) {
        if (!clusters.length || Math.abs(n.start_sec - clusters[clusters.length - 1][0].start_sec) > 0.015) {
          clusters.push([n]);
        } else {
          clusters[clusters.length - 1].push(n);
        }
      }
      let prevAnchor = null;
      let prevTarget = null;
      for (const cl of clusters) {
        for (const n of cl) {
          n.hand_shift = null;
        }
        const currAnchor = cl.reduce((s, n) => s + handAnchor(n.midi, n.finger, hand), 0) / cl.length;
        const target = hand === "left" ? cl[0] : cl[cl.length - 1];
        if (prevAnchor !== null && prevTarget !== null) {
          const delta = currAnchor - prevAnchor;
          if (Math.abs(delta) >= 4.0) {
            if (overwrite || !target.hand_shift_suppressed) {
              const direction = delta > 0 ? "right" : "left";
              const arrow = direction === "right" ? "→" : "←";
              target.hand_shift = {
                direction,
                arrow,
                dest_midi: target.midi,
                dest_pitch: target.pitch,
                dest_finger: target.finger,
                shift_semitones: Math.round(delta * 10) / 10,
                label: `${arrow} ${target.finger}→${target.pitch}`,
                reason: `Move ${hand} hand ${direction === "right" ? "up (right)" : "down (left)"} so finger ${target.finger} lands on ${target.pitch}.`,
                before_hand: snapshotHand(prevTarget, keys.get(prevTarget.measure) || defaultKey),
                after_hand: snapshotHand(target, keys.get(target.measure) || defaultKey),
              };
            }
            prevAnchor = currAnchor;
          } else {
            prevAnchor = prevAnchor * 0.65 + currAnchor * 0.35;
          }
        } else {
          prevAnchor = currAnchor;
        }
        prevTarget = target;
      }
    }

    for (const p of dataset.phrases) {
      const pNotes = dataset.notes.filter(n => n.phrase_id === p.id);
      const starts = {};
      for (const hand of ["left", "right"]) {
        const hNotes = pNotes.filter(n => n.hand === hand).sort((a, b) => a.start_sec - b.start_sec || a.midi - b.midi);
        if (!hNotes.length) { starts[hand] = null; continue; }
        const firstT = hNotes[0].start_sec;
        const firstCl = hNotes.filter(n => Math.abs(n.start_sec - firstT) <= 0.015);
        const anchorNote = hand === "left" ? firstCl[0] : firstCl[firstCl.length - 1];
        const fingers = {};
        for (const n of hNotes.slice(0, 5)) {
          if (!fingers[String(n.finger)]) fingers[String(n.finger)] = { midi: n.midi, pitch: n.pitch };
        }
        starts[hand] = {
          hand,
          first_time_sec: firstT,
          anchor_midi: anchorNote.midi,
          anchor_pitch: anchorNote.pitch,
          anchor_finger: anchorNote.finger,
          summary: firstCl.map(n => `F${n.finger} on ${n.pitch}`).join(", "),
          fingers,
        };
      }
      p.starting_positions = starts;
    }
  }

  function parseMidiArrayBuffer(arrayBuffer, fileName) {
    const bytes = new Uint8Array(arrayBuffer);
    const dv = new DataView(arrayBuffer);
    if (bytes.length < 14 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "MThd") {
      throw new Error("Invalid MIDI file: missing MThd header.");
    }
    const hdrLen = dv.getUint32(4, false);
    const nTracks = dv.getUint16(10, false);
    const division = dv.getUint16(12, false);
    if (division & 0x8000) throw new Error("SMPTE MIDI timecode is not supported.");
    const tpb = division;

    let pos = 8 + hdrLen;
    const tempoEvents = [];
    let timeSig = [4, 4];
    let keyFifths = null;
    let keyMinor = false;
    const rawNotes = [];
    const pedalRaw = [];
    const trackNames = {};

    for (let trk = 0; trk < nTracks; trk++) {
      if (pos + 8 > bytes.length) break;
      const magic = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
      if (magic !== "MTrk") break;
      const trkLen = dv.getUint32(pos + 4, false);
      pos += 8;
      const trkEnd = pos + trkLen;
      const p = { pos };
      let absTick = 0;
      let runningStatus = 0;
      const active = new Map();

      while (p.pos < trkEnd) {
        const delta = readVLQ(bytes, p);
        absTick += delta;
        if (p.pos >= trkEnd) break;
        let status = bytes[p.pos];
        if (status < 0x80) {
          status = runningStatus;
        } else {
          p.pos++;
          if (status < 0xF0) runningStatus = status;
        }

        if (status === 0xFF) {
          const metaType = bytes[p.pos++];
          const mlen = readVLQ(bytes, p);
          const mStart = p.pos;
          p.pos += mlen;
          if (metaType === 0x51 && mlen === 3) {
            const uspq = (bytes[mStart] << 16) | (bytes[mStart + 1] << 8) | bytes[mStart + 2];
            tempoEvents.push([absTick, uspq]);
          } else if (metaType === 0x58 && mlen >= 2 && absTick === 0) {
            timeSig = [bytes[mStart], Math.pow(2, bytes[mStart + 1])];
          } else if (metaType === 0x59 && mlen === 2 && keyFifths === null) {
            keyFifths = dv.getInt8(mStart);
            keyMinor = Boolean(bytes[mStart + 1]);
          } else if (metaType === 0x03) {
            trackNames[trk] = new TextDecoder().decode(bytes.subarray(mStart, mStart + mlen)).trim();
          }
        } else if (status === 0xF0 || status === 0xF7) {
          const slen = readVLQ(bytes, p);
          p.pos += slen;
        } else {
          const etype = status & 0xF0;
          const ch = status & 0x0F;
          if (etype === 0xC0 || etype === 0xD0) {
            p.pos += 1;
          } else if ([0x80, 0x90, 0xA0, 0xB0, 0xE0].includes(etype)) {
            const d1 = bytes[p.pos++];
            const d2 = bytes[p.pos++];
            const key = `${ch}:${d1}`;
            if (etype === 0x90 && d2 > 0) {
              if (!active.has(key)) active.set(key, []);
              active.get(key).push([absTick, d2]);
            } else if (etype === 0x80 || (etype === 0x90 && d2 === 0)) {
              const stack = active.get(key);
              if (stack && stack.length) {
                const [stTk, vel] = stack.shift();
                rawNotes.push({
                  midi: d1,
                  start_tick: stTk,
                  duration_tick: Math.max(1, absTick - stTk),
                  velocity: vel,
                  track: trk,
                });
              }
            } else if (etype === 0xB0 && d1 === 64) {
              pedalRaw.push([absTick, d2 >= 64]);
            }
          } else {
            break;
          }
        }
      }
      pos = trkEnd;
    }

    const pianoNotes = rawNotes.filter(n => n.midi >= 21 && n.midi <= 108);
    if (!pianoNotes.length) throw new Error("MIDI file contains no piano-range notes (A0..C8).");

    if (!tempoEvents.length || tempoEvents[0][0] > 0) tempoEvents.unshift([0, 500000]);
    tempoEvents.sort((a, b) => a[0] - b[0]);
    const segs = [];
    let curSec = 0;
    for (let i = 0; i < tempoEvents.length; i++) {
      const [tk, uspq] = tempoEvents[i];
      if (i > 0) {
        const [ptk, psec, puspq] = segs[segs.length - 1];
        curSec = psec + ((tk - ptk) / tpb) * (puspq / 1e6);
      }
      segs.push([tk, curSec, uspq]);
    }
    const tickToSec = (tk) => {
      let s = segs[0];
      for (const cand of segs) {
        if (cand[0] <= tk) s = cand; else break;
      }
      return s[1] + ((tk - s[0]) / tpb) * (s[2] / 1e6);
    };

    // Pedals
    pedalRaw.sort((a, b) => a[0] - b[0]);
    const pedals = [];
    let pedDown = null;
    for (const [tk, down] of pedalRaw) {
      if (down && pedDown === null) pedDown = tk;
      else if (!down && pedDown !== null) {
        if (tk > pedDown) {
          pedals.push({
            start_tick: pedDown, end_tick: tk,
            start_beat: Math.round((pedDown / tpb) * 10000) / 10000,
            end_beat: Math.round((tk / tpb) * 10000) / 10000,
            start_sec: tickToSec(pedDown), end_sec: tickToSec(tk),
          });
        }
        pedDown = null;
      }
    }

    const fifths = keyFifths !== null ? keyFifths : -3;
    const preferFlats = fifths < 0;
    const tonicMap = {
      "-7": "C♭", "-6": "G♭", "-5": "D♭", "-4": "A♭", "-3": "E♭", "-2": "B♭", "-1": "F",
      "0": "C", "1": "G", "2": "D", "3": "A", "4": "E", "5": "B", "6": "F♯", "7": "C♯",
    };

    // Track-based hand separation if 2 tracks exist
    const noteTracks = [...new Set(pianoNotes.map(n => n.track))].sort((a, b) => a - b);
    const trackHand = {};
    if (noteTracks.length === 2) {
      const [t0, t1] = noteTracks;
      const n0 = (trackNames[t0] || "").toLowerCase();
      const n1 = (trackNames[t1] || "").toLowerCase();
      if (n0.includes("left") || n0.includes("lh")) { trackHand[t0] = "left"; trackHand[t1] = "right"; }
      else if (n1.includes("left") || n1.includes("lh")) { trackHand[t1] = "left"; trackHand[t0] = "right"; }
      else {
        const a0 = pianoNotes.filter(n => n.track === t0).reduce((s, n) => s + n.midi, 0) / pianoNotes.filter(n => n.track === t0).length;
        const a1 = pianoNotes.filter(n => n.track === t1).reduce((s, n) => s + n.midi, 0) / pianoNotes.filter(n => n.track === t1).length;
        trackHand[t0] = a0 >= a1 ? "right" : "left";
        trackHand[t1] = a0 >= a1 ? "left" : "right";
      }
    }

    const [num, den] = timeSig;
    const bpmMeas = num * (4.0 / den);
    const maxTick = Math.max(...pianoNotes.map(n => n.start_tick + n.duration_tick));
    const totalMeasures = Math.max(1, Math.floor(((maxTick / tpb) - 1e-6) / bpmMeas) + 1);
    const phraseBars = 4;
    const nPhrases = Math.max(1, Math.ceil(totalMeasures / phraseBars));

    const phrases = [];
    for (let i = 0; i < nPhrases; i++) {
      const ms = i * phraseBars + 1, me = Math.min(totalMeasures, (i + 1) * phraseBars);
      const bs = (ms - 1) * bpmMeas, be = me * bpmMeas;
      phrases.push({
        id: `P${i + 1}`, name: `Phrase ${i + 1} (m.${ms}–${me})`,
        start_measure: ms, end_measure: me, start_beat: bs, end_beat: be,
        start_sec: tickToSec(Math.round(bs * tpb)), end_sec: tickToSec(Math.round(be * tpb)),
        starting_positions: {},
      });
    }
    const measures = [];
    for (let m = 1; m <= totalMeasures; m++) {
      const bs = (m - 1) * bpmMeas, be = m * bpmMeas;
      measures.push({
        measure: m, start_beat: bs, end_beat: be,
        start_sec: tickToSec(Math.round(bs * tpb)), end_sec: tickToSec(Math.round(be * tpb)),
        phrase_id: `P${Math.floor((m - 1) / phraseBars) + 1}`,
      });
    }

    pianoNotes.sort((a, b) => a.start_tick - b.start_tick || a.midi - b.midi);
    const notes = pianoNotes.map((rn, idx) => {
      const stSec = tickToSec(rn.start_tick);
      const endSec = tickToSec(rn.start_tick + rn.duration_tick);
      const durSec = Math.max(0.02, endSec - stSec);
      let sustEnd = Math.max(endSec, stSec + durSec);
      for (const ped of pedals) {
        if (ped.start_sec <= endSec && endSec <= ped.end_sec) sustEnd = Math.max(sustEnd, ped.end_sec);
      }
      const stBeat = rn.start_tick / tpb;
      const mNum = Math.min(totalMeasures, Math.floor(stBeat / bpmMeas) + 1);
      return {
        id: `n${String(idx + 1).padStart(4, "0")}`,
        midi: rn.midi,
        pitch: Geom.midiToPitchName(rn.midi, preferFlats),
        start_tick: rn.start_tick,
        duration_tick: rn.duration_tick,
        start_beat: Math.round(stBeat * 10000) / 10000,
        duration_beat: Math.round((rn.duration_tick / tpb) * 10000) / 10000,
        start_sec: stSec,
        duration_sec: durSec,
        sustain_end_sec: sustEnd,
        velocity: rn.velocity,
        hand: trackHand[rn.track] || (rn.midi >= 60 ? "right" : "left"),
        finger: 3,
        phrase_id: `P${Math.floor((mNum - 1) / phraseBars) + 1}`,
        measure: mNum,
        fingering_status: "suggested",
        hand_shift: null,
      };
    });

    const minM = Math.min(...notes.map(n => n.midi));
    const maxM = Math.max(...notes.map(n => n.midi));
    const dataset = {
      schema_version: "1.0",
      title: (fileName || "Imported MIDI").replace(/\.(mid|midi)$/i, ""),
      subtitle: "Imported MIDI — Hand & Fingering Editable",
      composer: "Imported",
      arranger: "MIDI File",
      source: {
        type: "midi_import",
        file: fileName || "imported.mid",
        provenance: `Imported in browser from ${fileName || "MIDI file"}.`,
        is_exact_target_song: false,
        hand_assignment_note: noteTracks.length === 2 ? "Two-track hand separation (editable)." : "Split at Middle C (C4) (editable).",
        fingering_note: "Auto-suggested beginner fingering (editable).",
        verified_notes: true,
      },
      key_signature: { tonic: tonicMap[String(fifths)] || "C", mode: keyMinor ? "minor" : "major", fifths, prefer_flats: preferFlats },
      time_signature: { numerator: num, denominator: den },
      ticks_per_beat: tpb,
      tempo_map: segs.map(([tk, sec, uspq]) => ({
        tick: tk, beat: tk / tpb, time_sec: sec, bpm: Math.round((60e6 / uspq) * 100) / 100,
      })),
      measures,
      phrases,
      pedals,
      recommended_keyboard: {
        default_range: Geom.chooseKeyboardRange(minM, maxM, true),
        song_min_midi: minM,
        song_max_midi: maxM,
      },
      notes,
    };

    return assignClientFingering(dataset, true);
  }

  global.PianoMidiParser = {
    parseMidiArrayBuffer,
    assignClientFingering,
    recomputeShiftsAndStarts,
  };
})(typeof window !== "undefined" ? window : globalThis);
