/**
 * renderer.js — Full-screen HiDPI Canvas piano-roll & realistic keyboard renderer.
 *
 * Strictly enforces:
 * - 76% falling notes / 24% keyboard flush against the bottom edge (zero footer)
 * - Exact center alignment between falling note bars and real piano keys
 * - Blue = left hand, Green = right hand, restrained yellow = hand-position change
 * - Subtle physical downward key press animation without horizontal shift
 * - Collision-free labels (adjacent pills for short notes; never distorts musical timing)
 * - Clear Step-by-Step visual states: PRESS NOW vs KEEP HOLDING vs RELEASE
 */
(function (global) {
  "use strict";

  const Geom = global.PianoGeom;

  const COLORS = {
    rollBg: "#16191f",
    lh: "#3b8de8",
    lhDark: "#1d5ba8",
    lhSoft: "rgba(59, 141, 232, 0.42)",
    lhKey: "#5aa3f5",
    lhHoldKey: "#2a4f7a",
    rh: "#5ec242",
    rhDark: "#2d7a1c",
    rhSoft: "rgba(94, 194, 66, 0.42)",
    rhKey: "#78d65c",
    rhHoldKey: "#2c5f28",
    shiftBg: "#f4c430",
    shiftBorder: "#b88a10",
    shiftText: "#181408",
    strike: "#ef6666",
    whiteKey: "#f7f7f2",
    whiteKeyC4: "#fff2cc",
    blackKey: "#181b20",
    midCAccent: "#e09a18",
    releaseOutline: "#ff9b54",
    rollMark: "#e58cff",
  };

  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  class PianoRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.width = 1180;
      this.height = 820;
      this.dpr = 1;

      // Layout metrics
      this.strikeY = Math.round(this.height * 0.76);
      this.kbHeight = this.height - this.strikeY;

      // Keyboard view state (stable during playback unless user zooms/pans or song needs 88 keys)
      this.range = [Geom.RANGE_61[0], Geom.RANGE_61[1]];
      this.layout = Geom.buildKeyboardLayout(this.range[0], this.range[1]);
      this.zoom = 1.0;        // 1.0 = full range fits width; up to 2.5
      this.panRatio = 0.0;    // 0.0 .. 1.0 horizontal scroll fraction when zoom > 1

      // Smooth press depth animation per MIDI key (0..1)
      this.pressAnim = new Map();
      this.manualPressed = new Map(); // midi -> hand ("right") for direct tap-to-play

      // Interactive hit regions updated each frame
      this.noteHitRegions = [];
      this.shiftHitRegions = [];
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.width = Math.max(320, Math.round(rect.width));
      this.height = Math.max(this.handPreviewVisible ? 1 : 240, Math.round(rect.height));
      this.dpr = Math.min(2.5, global.devicePixelRatio || 1);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.strikeY = Math.round(this.height * 0.76);
      this.kbHeight = this.height - this.strikeY;
    }

    setRange(startMidi, endMidi) {
      if (this.range[0] === startMidi && this.range[1] === endMidi) return;
      this.range = [startMidi, endMidi];
      this.layout = Geom.buildKeyboardLayout(startMidi, endMidi);
    }

    setZoom(z) {
      this.zoom = Math.max(1.0, Math.min(2.5, Number(z)));
      if (this.zoom <= 1.001) this.panRatio = 0.0;
    }

    setPanRatio(r) {
      this.panRatio = Math.max(0.0, Math.min(1.0, Number(r)));
    }

    panByPixels(dx) {
      if (this.zoom <= 1.001) return;
      const totalPx = this.width * this.zoom;
      const maxOffset = Math.max(1, totalPx - this.width);
      this.panRatio = Math.max(0, Math.min(1, this.panRatio - dx / maxOffset));
    }

    getKeyMetrics() {
      const totalPx = this.width * this.zoom;
      const unitW = totalPx / this.layout.totalUnits;
      const maxOffset = Math.max(0, totalPx - this.width);
      const offsetX = -this.panRatio * maxOffset;
      return { unitW, offsetX, totalPx };
    }

    hitTestKey(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (y < this.strikeY) return null;
      const { unitW, offsetX } = this.getKeyMetrics();
      const blackH = this.kbHeight * Geom.BLACK_KEY_HEIGHT_RATIO;

      // Check black keys first (they sit on top of white keys)
      if (y <= this.strikeY + blackH) {
        for (const k of this.layout.keys) {
          if (!k.isBlack) continue;
          const kx = offsetX + k.x * unitW;
          const kw = k.width * unitW;
          if (x >= kx && x <= kx + kw) return k.midi;
        }
      }
      for (const k of this.layout.keys) {
        if (k.isBlack) continue;
        const kx = offsetX + k.x * unitW;
        const kw = k.width * unitW;
        if (x >= kx && x <= kx + kw) return k.midi;
      }
      return null;
    }

    hitTestShiftBadge(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      for (let i = this.shiftHitRegions.length - 1; i >= 0; i--) {
        const r = this.shiftHitRegions[i];
        if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
          return r.note;
        }
      }
      return null;
    }

    hitTestNote(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      for (let i = this.noteHitRegions.length - 1; i >= 0; i--) {
        const r = this.noteHitRegions[i];
        if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
          return r.note;
        }
      }
      return null;
    }

    render(state) {
      const ctx = this.ctx;
      const W = this.width;
      const H = this.height;
      const strikeY = this.strikeY;
      const kbH = this.kbHeight;
      const { unitW, offsetX } = this.getKeyMetrics();

      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      // 1. Background
      ctx.fillStyle = COLORS.rollBg;
      ctx.fillRect(0, 0, W, strikeY);

      const dataset = state.dataset;
      if (!dataset) {
        ctx.restore();
        return;
      }

      const preferFlats = state.preferFlats ?? Boolean(dataset.key_signature && dataset.key_signature.prefer_flats);
      const songTime = state.songTime;
      const pageReady = state.pageStart != null && !state.pageMoving;
      const timeTolerance = 0.000002;  // The source rounds note times to microseconds.
      const continuesFromPreviousPage = (n) => pageReady &&
        n.start_sec < state.pageStart - timeTolerance &&
        n.start_sec + n.duration_sec > state.pageStart + timeTolerance;
      const visibleWindowSec = state.visibleWindowSec || 3.6;
      const pxPerSec = strikeY / visibleWindowSec;

      const timeToY = (t) => strikeY - (t - songTime) * pxPerSec;
      const pageY = pageReady ? Math.min(strikeY, timeToY(state.pageStart)) : strikeY;
      const playheadTime = pageReady ? state.pageStart : songTime;
      // Where the next forward swipe will start: notes above this line come back on the next screen.
      const nextY = state.nextPage && !state.pageMoving ? timeToY(state.nextPage.start) : null;
      const showNext = nextY != null && nextY > 14 && nextY < strikeY - 20;
      const isLeadInNote = (n) => pageReady &&
        n.start_sec + n.duration_sec <= state.pageStart + timeTolerance;

      // Filter notes by hand visibility
      const visNotes = dataset.notes.filter(n =>
        (n.hand === "left" && state.showLeft) || (n.hand === "right" && state.showRight)
      );

      // Determine visible window notes & active notes
      const windowEnd = songTime + visibleWindowSec + 0.35;
      const windowStart = songTime - 0.15;
      const inView = [];
      const activePitchesInView = new Map(); // midi -> hand
      const pressedKeys = new Map();         // midi -> { hand, finger, mode: 'press'|'hold'|'release', note }

      // Step-by-step state vs continuous playback state
      if (!state.pageMoving && !pageReady && state.stepMode && state.stepState) {
        for (const n of state.stepState.holdNotes) {
          if ((n.hand === "left" && !state.showLeft) || (n.hand === "right" && !state.showRight)) continue;
          pressedKeys.set(n.midi, { hand: n.hand, finger: n.finger, kind: "hold", note: n });
        }
        for (const n of state.stepState.releaseNotes) {
          if ((n.hand === "left" && !state.showLeft) || (n.hand === "right" && !state.showRight)) continue;
          if (!pressedKeys.has(n.midi)) {
            pressedKeys.set(n.midi, { hand: n.hand, finger: n.finger, kind: "release", note: n });
          }
        }
        for (const n of state.stepState.pressNotes) {
          if ((n.hand === "left" && !state.showLeft) || (n.hand === "right" && !state.showRight)) continue;
          pressedKeys.set(n.midi, { hand: n.hand, finger: n.finger, kind: "press", note: n });
        }
      }

      for (const n of visNotes) {
        const nStart = n.start_sec;
        const nEnd = n.start_sec + n.duration_sec;
        if (nEnd >= windowStart && nStart <= windowEnd) {
          inView.push(n);
          activePitchesInView.set(n.midi, n.hand);
        }
        if (continuesFromPreviousPage(n)) {
          pressedKeys.set(n.midi, { hand: n.hand, finger: n.finger, kind: "hold", note: n });
        } else if ((!state.stepMode || pageReady) && !state.pageMoving) {
          const tolerance = pageReady ? timeTolerance : 0;
          if (playheadTime >= nStart - tolerance && playheadTime < nEnd - tolerance) {
            pressedKeys.set(n.midi, { hand: n.hand, finger: n.finger, kind: "press", note: n });
          }
        }
      }

      // Merge direct user key taps
      for (const [m, info] of this.manualPressed.entries()) {
        if (!pressedKeys.has(m)) {
          pressedKeys.set(m, { hand: info.hand || "right", finger: null, kind: "press", note: null });
        }
      }

      // 2. Vertical pitch guides (subtle octave C lines + stronger guides for active pitches)
      for (const k of this.layout.keys) {
        const cx = offsetX + k.center * unitW;
        if (cx < -unitW || cx > W + unitW) continue;
        if (!k.isBlack && k.midi % 12 === 0) {
          const lx = offsetX + k.x * unitW;
          ctx.strokeStyle = k.midi === 60 ? "rgba(224, 154, 24, 0.30)" : "rgba(255, 255, 255, 0.08)";
          ctx.lineWidth = k.midi === 60 ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(lx, 0);
          ctx.lineTo(lx, strikeY);
          ctx.stroke();
        }
        if (activePitchesInView.has(k.midi)) {
          const hand = activePitchesInView.get(k.midi);
          ctx.strokeStyle = hand === "left" ? "rgba(59, 141, 232, 0.24)" : "rgba(94, 194, 66, 0.24)";
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(cx, 0);
          ctx.lineTo(cx, strikeY);
          ctx.stroke();
        }
      }

      // 3. Horizontal measure & beat lines + A-B loop region shading
      if (state.loopEnabled && state.loopA !== null && state.loopB !== null && state.loopB > state.loopA) {
        const yB = Math.max(0, timeToY(state.loopB));
        const yA = Math.min(strikeY, timeToY(state.loopA));
        if (yA > yB) {
          ctx.fillStyle = "rgba(244, 196, 48, 0.07)";
          ctx.fillRect(0, yB, W, yA - yB);
          ctx.strokeStyle = "rgba(244, 196, 48, 0.45)";
          ctx.lineWidth = 1.2;
          ctx.setLineDash([6, 4]);
          if (yA <= strikeY && yA >= 0) {
            ctx.beginPath(); ctx.moveTo(0, yA); ctx.lineTo(W, yA); ctx.stroke();
          }
          if (yB <= strikeY && yB >= 0) {
            ctx.beginPath(); ctx.moveTo(0, yB); ctx.lineTo(W, yB); ctx.stroke();
          }
          ctx.setLineDash([]);
        }
      }

      const ts = dataset.time_signature || { numerator: 4, denominator: 4 };
      const beatsPerMeas = ts.numerator * (4 / ts.denominator);
      ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textBaseline = "bottom";
      ctx.textAlign = "left";

      for (const meas of dataset.measures) {
        if (meas.end_sec < songTime - 0.1 || meas.start_sec > windowEnd) continue;
        const mDur = meas.end_sec - meas.start_sec;
        const secPerBeat = mDur / Math.max(1, beatsPerMeas);
        for (let b = 0; b < beatsPerMeas; b++) {
          const bt = meas.start_sec + b * secPerBeat;
          const y = timeToY(bt);
          if (y < -2 || y > strikeY + 2) continue;
          if (b === 0) {
            if (pageReady && pageY < strikeY - 2 && Math.abs(y - pageY) < 2) continue;
            if (showNext && Math.abs(y - nextY) < 2) continue;
            ctx.strokeStyle = "rgba(255, 255, 255, 0.17)";
            ctx.lineWidth = 1.2;
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
            ctx.fillStyle = "rgba(186, 196, 214, 0.65)";
            ctx.fillText(`m.${meas.measure}`, 8, y - 3);
          } else {
            ctx.strokeStyle = "rgba(255, 255, 255, 0.055)";
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
          }
        }
      }

      // 3b. Sustain pedal strip along left edge + italic dynamic markings (pp..ff)
      if (Array.isArray(dataset.pedals) && dataset.pedals.length) {
        ctx.save();
        ctx.font = "italic 600 10px Georgia, serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        for (const ped of dataset.pedals) {
          if (ped.end_sec < songTime - 0.1 || ped.start_sec > windowEnd) continue;
          const yBot = Math.min(strikeY, timeToY(ped.start_sec));
          const yTop = Math.max(0, timeToY(ped.end_sec));
          if (yBot <= yTop + 1) continue;
          ctx.fillStyle = "rgba(86, 204, 242, 0.55)";
          ctx.fillRect(1, yTop, 3, yBot - yTop);
          const rawBot = timeToY(ped.start_sec);
          if (rawBot >= 12 && rawBot <= strikeY + 2) {
            ctx.fillStyle = "rgba(126, 220, 250, 0.85)";
            ctx.fillText("Ped.", 8, Math.min(rawBot, strikeY) - 14);
          }
        }
        ctx.restore();
      }
      if (Array.isArray(dataset.dynamics) && dataset.dynamics.length) {
        ctx.save();
        ctx.font = "italic 700 12px Georgia, serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        for (const dyn of dataset.dynamics) {
          if (dyn.start_sec < songTime - 0.1 || dyn.start_sec > windowEnd) continue;
          const y = timeToY(dyn.start_sec);
          if (y < 12 || y > strikeY + 2) continue;
          ctx.fillStyle = "#f5d061";
          ctx.fillText(dyn.label, 42, Math.min(y, strikeY) - 2);
        }
        ctx.restore();
      }

      if (pageReady && pageY < strikeY - 2) {
        ctx.fillStyle = "rgba(13, 17, 24, 0.38)";
        ctx.fillRect(0, pageY, W, strikeY - pageY);
        ctx.strokeStyle = "rgba(186, 196, 214, 0.63)";
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(0, pageY); ctx.lineTo(W, pageY); ctx.stroke();

        ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textBaseline = "top";
        ctx.fillStyle = "#b9c3d4";
        ctx.fillText(`Bar ${state.pageMeasure} · Start here`, 8, pageY + 7);
      }

      if (showNext) {
        ctx.fillStyle = "rgba(245, 190, 60, 0.07)";
        ctx.fillRect(0, 0, W, nextY);
      }

      // 4. Falling note bars + collision-free labels + yellow shift badges
      this.noteHitRegions = [];
      this.shiftHitRegions = [];
      const occupiedBoxes = [];
      const wideChordTags = [];
      const boxOverlaps = (x1, y1, x2, y2) => {
        for (const [ox1, oy1, ox2, oy2] of occupiedBoxes) {
          if (!(x2 < ox1 || x1 > ox2 || y2 < oy1 || y1 > oy2)) return true;
        }
        return false;
      };

      for (const n of inView) {
        const k = this.layout.byMidi.get(n.midi);
        if (!k) continue;
        const cx = offsetX + k.center * unitW;
        const rawW = k.width * unitW * (k.isBlack ? 0.96 : 0.86);
        const barW = Math.max(12, rawW);
        const bx = cx - barW / 2;
        if (bx + barW < -20 || bx > W + 20) continue;

        const yBot = timeToY(n.start_sec);
        const yTop = timeToY(n.start_sec + n.duration_sec);
        // Subtle 2px gap at top so repeated notes remain cleanly separated without changing onset yBot
        const drawTop = Math.max(-4, yTop + 1.5);
        const drawBot = Math.min(strikeY, yBot);
        if (drawBot <= -4 || drawTop >= strikeY || (pageReady && yTop >= strikeY)) continue;
        const barH = Math.max(5, drawBot - drawTop);
        const clampedTop = drawBot - barH;

        const isLH = n.hand === "left";
        const isCurrentPress = pressedKeys.has(n.midi) && pressedKeys.get(n.midi).note && pressedKeys.get(n.midi).note.id === n.id;
        const isSelected = state.selectedNoteId === n.id;
        const leadInNote = isLeadInNote(n);
        if (leadInNote) ctx.globalAlpha = 0.7;

        // Subtle pedal sustain extension indicator above physical release (distinguishes sustain vs release!)
        if (n.sustain_end_sec && n.sustain_end_sec > n.start_sec + n.duration_sec + 0.04) {
          const ySust = Math.max(0, timeToY(n.sustain_end_sec));
          if (ySust < clampedTop - 2) {
            ctx.strokeStyle = isLH ? "rgba(116, 178, 248, 0.35)" : "rgba(146, 224, 122, 0.35)";
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(cx, clampedTop);
            ctx.lineTo(cx, ySust);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }

        // Main bar body
        roundRectPath(ctx, bx, clampedTop, barW, barH, Math.min(6, barW * 0.25));
        const isContinuation = continuesFromPreviousPage(n);
        ctx.fillStyle = isContinuation ? (isLH ? "#284f7a" : "#32582d") : (isLH ? COLORS.lh : COLORS.rh);
        ctx.fill();

        ctx.lineWidth = isSelected ? 2.5 : (isCurrentPress ? 2 : 1);
        ctx.strokeStyle = isSelected ? "#ffffff" : (isCurrentPress ? "#fff5cc" : (isLH ? COLORS.lhDark : COLORS.rhDark));
        ctx.stroke();

        // Chord too wide for one hand: dashed orange outline + "roll" tag on its lowest note
        if (n.chord_too_wide && !isContinuation) {
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 2;
          ctx.strokeStyle = COLORS.rollMark;
          roundRectPath(ctx, bx - 1.5, clampedTop - 1.5, barW + 3, barH + 3, Math.min(6, barW * 0.25));
          ctx.stroke();
          ctx.restore();
          const isLowest = !inView.some(o => o !== n && o.chord_too_wide && o.hand === n.hand &&
            Math.abs(o.start_sec - n.start_sec) <= 0.015 && o.midi < n.midi);
          if (isLowest) wideChordTags.push({ bx, barW, yBot: drawBot });
        }

        // Small status dot for user_edited / teacher_verified notes in edit mode
        if (state.editMode && (n.fingering_status === "user_edited" || n.fingering_status === "teacher_verified")) {
          ctx.fillStyle = n.fingering_status === "teacher_verified" ? "#34d399" : "#fbbf24";
          ctx.beginPath();
          ctx.arc(bx + barW - 4, clampedTop + 4, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        this.noteHitRegions.push({ x: bx, y: clampedTop, w: barW, h: barH, note: n });
        occupiedBoxes.push([bx, clampedTop, bx + barW, drawBot]);

        // Bar labels: prominent finger + smaller pitch+octave
        const fStr = String(n.finger);
        const pStr = n.pitch;
        const fgMain = isLH ? "#ffffff" : "#0b1c0b";
        const fgSub = isLH ? "rgba(232,244,255,0.92)" : "rgba(12,38,12,0.88)";

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        if (isContinuation) {
          if (pageY - clampedTop >= 11 && barW >= 18) {
            ctx.font = "700 8px -apple-system, BlinkMacSystemFont, sans-serif";
            ctx.fillStyle = "#ffffff";
            ctx.fillText("HOLD", cx, (clampedTop + pageY) / 2, barW - 2);
          }
          continue;
        }

        if (barH >= 32 && barW >= 18) {
          const fSize = Math.max(12, Math.min(18, Math.round(barW * 0.62)));
          const pSize = Math.max(9, Math.min(11, Math.round(barW * 0.38)));
          const anchorY = drawBot - 18;
          ctx.font = `700 ${fSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = fgMain;
          ctx.fillText(fStr, cx, anchorY - 4);
          ctx.font = `600 ${pSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = fgSub;
          ctx.fillText(pStr, cx, anchorY + 10);
        } else if (barH >= 17 && barW >= 14) {
          const fSize = Math.max(11, Math.min(15, Math.round(barW * 0.56)));
          ctx.font = `700 ${fSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillStyle = fgMain;
          ctx.fillText(fStr, cx, clampedTop + barH / 2);

          // Adjacent pitch pill without distorting duration
          const tagW = 32, tagH = 15;
          const ty = Math.max(2, Math.min(strikeY - tagH - 2, clampedTop + barH / 2 - tagH / 2));
          let tx = bx + barW + 4;
          if (tx + tagW > W - 4 || boxOverlaps(tx, ty, tx + tagW, ty + tagH)) {
            tx = Math.max(4, bx - tagW - 4);
          }
          roundRectPath(ctx, tx, ty, tagW, tagH, 4);
          ctx.fillStyle = "rgba(28, 33, 42, 0.92)";
          ctx.fill();
          ctx.strokeStyle = isLH ? COLORS.lh : COLORS.rh;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillStyle = "#eef2f8";
          ctx.fillText(pStr, tx + tagW / 2, ty + tagH / 2 + 0.5);
          occupiedBoxes.push([tx, ty, tx + tagW, ty + tagH]);
        } else {
          // Very short note: compact adjacent callout pill "F·Pitch"
          const tagTxt = `${fStr}·${pStr}`;
          const tagW = 42, tagH = 16;
          const ty = Math.max(2, Math.min(strikeY - tagH - 2, clampedTop + barH / 2 - tagH / 2));
          let tx = bx + barW + 4;
          if (tx + tagW > W - 4 || boxOverlaps(tx, ty, tx + tagW, ty + tagH)) {
            tx = Math.max(4, bx - tagW - 4);
          }
          roundRectPath(ctx, tx, ty, tagW, tagH, 4);
          ctx.fillStyle = "rgba(28, 33, 42, 0.94)";
          ctx.fill();
          ctx.strokeStyle = isLH ? COLORS.lh : COLORS.rh;
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.font = "700 10px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillStyle = "#f4f7fb";
          ctx.fillText(tagTxt, tx + tagW / 2, ty + tagH / 2 + 0.5);
          occupiedBoxes.push([tx, ty, tx + tagW, ty + tagH]);
        }
        if (leadInNote) ctx.globalAlpha = 1;
      }

      // 4b. "roll" tags for chords too wide for one hand
      for (const t of wideChordTags) {
        ctx.font = "700 10px -apple-system, BlinkMacSystemFont, sans-serif";
        const tw = 34, th = 15;
        const ty = Math.max(2, Math.min(strikeY - th - 2, t.yBot - th - 2));
        let tx = t.bx - tw - 4;
        if (tx < 4 || boxOverlaps(tx, ty, tx + tw, ty + th)) tx = t.bx + t.barW + 4;
        roundRectPath(ctx, tx, ty, tw, th, 4);
        ctx.fillStyle = COLORS.rollMark;
        ctx.fill();
        ctx.fillStyle = "#1a1005";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("roll", tx + tw / 2, ty + th / 2 + 0.5);
        occupiedBoxes.push([tx, ty, tx + tw, ty + th]);
      }

      // 5. Yellow hand-position shift badges (drawn above bars so always crisp and tappable)
      for (const n of inView) {
        if (!n.hand_shift || isLeadInNote(n) || continuesFromPreviousPage(n)) continue;
        const k = this.layout.byMidi.get(n.midi);
        if (!k) continue;
        const yBot = timeToY(n.start_sec);
        if (yBot < 8 || yBot > strikeY + 4) continue;
        const cx = offsetX + k.center * unitW;
        const barW = Math.max(12, k.width * unitW * (k.isBlack ? 0.96 : 0.86));
        const bx = cx - barW / 2;

        const lbl = n.hand_shift.label;
        ctx.font = "700 11px -apple-system, BlinkMacSystemFont, sans-serif";
        const badgeW = Math.max(58, Math.ceil(ctx.measureText(lbl).width) + 14);
        const badgeH = 20;
        const by = Math.max(4, Math.min(strikeY - badgeH - 4, yBot - badgeH - 2));
        const cands = n.hand_shift.direction === "right"
          ? [bx - badgeW - 6, bx + barW + 6]
          : [bx + barW + 6, bx - badgeW - 6];
        let tx = cands[0];
        for (const c of cands) {
          if (c >= 4 && c + badgeW <= W - 4 && !boxOverlaps(c, by, c + badgeW, by + badgeH)) {
            tx = c;
            break;
          }
        }
        tx = Math.max(4, Math.min(W - badgeW - 4, tx));
        roundRectPath(ctx, tx, by, badgeW, badgeH, 5);
        ctx.fillStyle = COLORS.shiftBg;
        ctx.fill();
        ctx.strokeStyle = COLORS.shiftBorder;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = COLORS.shiftText;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, tx + badgeW / 2, by + badgeH / 2 + 0.5);

        occupiedBoxes.push([tx, by, tx + badgeW, by + badgeH]);
        this.shiftHitRegions.push({ x: tx, y: by, w: badgeW, h: badgeH, note: n });
      }

      // 6. Phrase starting positions (when paused near a phrase start or always when paused at 0)
      const startBadges = new Map(); // midi -> { hand, finger }
      if (state.nextPage && pageReady && !showNext) {
        // The page ends exactly at the top edge: everything on screen belongs to this page.
        ctx.save();
        ctx.fillStyle = "rgba(245, 190, 60, 0.9)";
        ctx.fillRect(0, 0, W, 3);
        const label = `↑ Next page: Bar ${state.nextPage.measure}`;
        ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const tw = ctx.measureText(label).width;
        const x = (W - tw) / 2;
        ctx.fillStyle = "rgba(13, 17, 24, 0.88)";
        ctx.fillRect(x - 6, 3, tw + 12, 17);
        ctx.fillStyle = "#f5c04a";
        ctx.fillText(label, x, 12);
        ctx.restore();
      }

      if (showNext) {
        ctx.save();
        ctx.strokeStyle = "rgba(245, 190, 60, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([8, 6]);
        ctx.beginPath(); ctx.moveTo(0, nextY); ctx.lineTo(W, nextY); ctx.stroke();
        ctx.setLineDash([]);
        const label = `Bar ${state.nextPage.measure} · Next page (⏭) starts here ↑`;
        ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(13, 17, 24, 0.85)";
        ctx.fillRect(4, nextY - 18, tw + 10, 16);
        ctx.fillStyle = "#f5c04a";
        ctx.fillText(label, 9, nextY - 4);
        ctx.restore();
      }

      if (!state.isPlaying && !state.stepMode && !state.pageMoving && state.showStartPositions) {
        const currPhrase = dataset.phrases.find(p => Math.abs(playheadTime - p.start_sec) <= 0.12);
        if (currPhrase && currPhrase.starting_positions) {
          for (const hand of ["left", "right"]) {
            if (hand === "left" && !state.showLeft) continue;
            if (hand === "right" && !state.showRight) continue;
            const sp = currPhrase.starting_positions[hand];
            if (sp && sp.anchor_midi) {
              startBadges.set(sp.anchor_midi, { hand, finger: sp.anchor_finger });
            }
          }
        }
      }

      // 7. Realistic Piano Keyboard flush against bottom edge (24% of screen)
      this._drawKeyboard(ctx, W, strikeY, kbH, unitW, offsetX, preferFlats, pressedKeys, startBadges);

      // 8. Thin crisp horizontal strike line immediately above keyboard
      ctx.strokeStyle = pageY < strikeY - 2 ? "#394452" : COLORS.strike;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, strikeY);
      ctx.lineTo(W, strikeY);
      ctx.stroke();

      // Show cues where this page starts in practice view.
      for (const [midi, pInfo] of pressedKeys.entries()) {
        if (pInfo.kind !== "press") continue;
        const k = this.layout.byMidi.get(midi);
        if (!k) continue;
        const kx = offsetX + k.x * unitW;
        const kw = k.width * unitW;
        ctx.fillStyle = pInfo.hand === "left" ? "rgba(90, 163, 245, 0.65)" : "rgba(120, 214, 92, 0.65)";
        ctx.fillRect(kx, pageY - 3, kw, 6);
      }

      // 9. Count-in overlay (centered unobtrusively when counting in)
      if (state.countInBeat !== null && state.countInBeat !== undefined) {
        ctx.fillStyle = "rgba(16, 19, 25, 0.55)";
        roundRectPath(ctx, W / 2 - 58, strikeY / 2 - 48, 116, 96, 18);
        ctx.fill();
        ctx.fillStyle = "#f4c430";
        ctx.font = "800 54px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(state.countInBeat), W / 2, strikeY / 2 - 4);
        ctx.fillStyle = "#cfd6e4";
        ctx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillText("COUNT-IN", W / 2, strikeY / 2 + 32);
      }

      ctx.restore();
    }

    _drawKeyboard(ctx, W, strikeY, kbH, unitW, offsetX, preferFlats, pressedKeys, startBadges) {
      const blackH = kbH * Geom.BLACK_KEY_HEIGHT_RATIO;

      // Update smooth vertical press animation values (never alters X coordinate!)
      for (const k of this.layout.keys) {
        const pInfo = pressedKeys.get(k.midi);
        const target = (pInfo && (pInfo.kind === "press" || pInfo.kind === "hold")) ? 1.0 : 0.0;
        const cur = this.pressAnim.get(k.midi) || 0.0;
        const next = cur + (target - cur) * 0.42;
        this.pressAnim.set(k.midi, Math.abs(next - target) < 0.02 ? target : next);
      }

      // White keys background strip
      ctx.fillStyle = "#2b303a";
      ctx.fillRect(0, strikeY, W, kbH);

      // --- Draw White Keys ---
      for (const k of this.layout.keys) {
        if (k.isBlack) continue;
        const kx = offsetX + k.x * unitW;
        const kw = k.width * unitW;
        if (kx + kw < -2 || kx > W + 2) continue;

        const pInfo = pressedKeys.get(k.midi);
        const press = this.pressAnim.get(k.midi) || 0.0;
        const downShift = press * 3.5; // physical downward press without horizontal shift!
        const isC4 = k.midi === 60;

        let fill = isC4 ? COLORS.whiteKeyC4 : COLORS.whiteKey;
        if (pInfo) {
          if (pInfo.kind === "press") fill = pInfo.hand === "left" ? COLORS.lhKey : COLORS.rhKey;
          else if (pInfo.kind === "hold") fill = pInfo.hand === "left" ? "#a6ccf8" : "#b8e8a8";
        }

        // Key recess shadow when depressed
        ctx.fillStyle = "#1c2028";
        ctx.fillRect(kx, strikeY, kw, kbH);

        // Key face shifted slightly downward when pressed
        const faceY = strikeY + downShift;
        const faceH = kbH - downShift;
        ctx.fillStyle = fill;
        ctx.fillRect(kx + 0.5, faceY, kw - 1.0, faceH);

        // Top depth shadow under strike line (stronger when pressed)
        const grad = ctx.createLinearGradient(0, faceY, 0, faceY + 14);
        grad.addColorStop(0, press > 0.1 ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.12)");
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = grad;
        ctx.fillRect(kx + 0.5, faceY, kw - 1.0, 14);

        // Bottom edge bevel (flattens slightly when key goes down)
        ctx.fillStyle = press > 0.2 ? "rgba(0,0,0,0.18)" : "rgba(0,0,0,0.09)";
        ctx.fillRect(kx + 0.5, strikeY + kbH - (press > 0.2 ? 2 : 5), kw - 1.0, press > 0.2 ? 2 : 5);

        // Key divider border
        ctx.strokeStyle = "#4c5360";
        ctx.lineWidth = 1;
        ctx.strokeRect(kx + 0.5, faceY, kw - 1.0, faceH);

        // Middle C warm accent bar at bottom
        if (isC4) {
          ctx.fillStyle = COLORS.midCAccent;
          ctx.fillRect(kx + 2, strikeY + kbH - 6, kw - 4, 5);
        }

        // Release cue outline in Step-by-Step mode
        if (pInfo && pInfo.kind === "release") {
          ctx.strokeStyle = COLORS.releaseOutline;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(kx + 2, strikeY + 2, kw - 4, kbH - 4);
          ctx.setLineDash([]);
        }

        // Pitch + octave label near bottom of white key
        const label = Geom.midiToPitchName(k.midi, preferFlats);
        const fontSize = unitW >= 26 ? 11 : (unitW >= 18 ? 9.5 : 8);
        ctx.font = `${isC4 || k.midi % 12 === 0 ? "700" : "500"} ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = pInfo && pInfo.kind === "press"
          ? (pInfo.hand === "left" ? "#ffffff" : "#0b1f0b")
          : (isC4 ? "#8a5200" : (k.midi % 12 === 0 ? "#181c24" : "#565e6d"));
        ctx.fillText(label, kx + kw / 2, strikeY + kbH - (isC4 ? 14 : 12));

        // Finger / HOLD / REL badge on white key (lower white area below black keys)
        const badgeCy = strikeY + blackH + (kbH - blackH) * 0.36 + downShift * 0.5;
        if (pInfo && pInfo.kind === "press" && pInfo.finger) {
          const r = Math.min(11, kw * 0.38);
          ctx.fillStyle = pInfo.hand === "left" ? "#154682" : "#1f5c14";
          ctx.beginPath(); ctx.arc(kx + kw / 2, badgeCy, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.font = `800 ${Math.round(r * 1.25)}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillText(String(pInfo.finger), kx + kw / 2, badgeCy + 0.5);
        } else if (pInfo && pInfo.kind === "hold") {
          ctx.fillStyle = pInfo.hand === "left" ? "#154682" : "#1f5c14";
          ctx.font = "800 8px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillText("HOLD", kx + kw / 2, badgeCy);
        } else if (pInfo && pInfo.kind === "release") {
          ctx.fillStyle = "#c25008";
          ctx.font = "800 8px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillText("REL", kx + kw / 2, badgeCy);
        } else if (startBadges.has(k.midi)) {
          const sb = startBadges.get(k.midi);
          const r = Math.min(10, kw * 0.34);
          ctx.fillStyle = sb.hand === "left" ? COLORS.lh : COLORS.rh;
          ctx.beginPath(); ctx.arc(kx + kw / 2, badgeCy, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.font = `700 ${Math.round(r * 1.2)}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillText(String(sb.finger), kx + kw / 2, badgeCy + 0.5);
        }
      }

      // --- Draw Black Keys on top ---
      for (const k of this.layout.keys) {
        if (!k.isBlack) continue;
        const kx = offsetX + k.x * unitW;
        const kw = k.width * unitW;
        if (kx + kw < -2 || kx > W + 2) continue;

        const pInfo = pressedKeys.get(k.midi);
        const press = this.pressAnim.get(k.midi) || 0.0;
        const downShift = press * 3.0;
        const bh = blackH;

        let fill = COLORS.blackKey;
        if (pInfo) {
          if (pInfo.kind === "press") fill = pInfo.hand === "left" ? COLORS.lh : COLORS.rh;
          else if (pInfo.kind === "hold") fill = pInfo.hand === "left" ? COLORS.lhHoldKey : COLORS.rhHoldKey;
        }

        // Drop shadow under black key
        ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
        roundRectPath(ctx, kx + 1, strikeY + 2, kw, bh + 1, 3);
        ctx.fill();

        // Main black key body (shifted subtly down on press)
        roundRectPath(ctx, kx, strikeY + downShift, kw, bh - downShift * 0.3, 3);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = pInfo && pInfo.kind === "release" ? COLORS.releaseOutline : "#090b0e";
        ctx.lineWidth = pInfo && pInfo.kind === "release" ? 2.2 : 1;
        ctx.stroke();

        // Highlight bevel on unpressed black key
        if (!pInfo || pInfo.kind === "release") {
          ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
          ctx.fillRect(kx + 2, strikeY + downShift + 2, Math.max(2, kw - 4), Math.max(4, bh - 16));
        }

        // Subtle flat label near bottom of black key when readable
        if (kw >= 11) {
          const pcLbl = Geom.midiToPitchName(k.midi, preferFlats).slice(0, -1);
          ctx.font = `600 ${kw >= 17 ? 9.5 : 8}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = pInfo && pInfo.kind === "press"
            ? (pInfo.hand === "left" ? "#ffffff" : "#0b1e0b")
            : "rgba(208, 215, 228, 0.85)";
          ctx.fillText(pcLbl, kx + kw / 2, strikeY + bh - 10 + downShift * 0.4);
        }

        // Finger / HOLD / REL badge on black key
        const bCy = strikeY + bh * 0.46 + downShift * 0.5;
        if (pInfo && pInfo.kind === "press" && pInfo.finger) {
          const r = Math.min(9.5, kw * 0.44);
          ctx.fillStyle = "#ffffff";
          ctx.beginPath(); ctx.arc(kx + kw / 2, bCy, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = pInfo.hand === "left" ? "#154682" : "#1b5412";
          ctx.font = `800 ${Math.round(r * 1.3)}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillText(String(pInfo.finger), kx + kw / 2, bCy + 0.5);
        } else if (pInfo && pInfo.kind === "hold") {
          ctx.fillStyle = "#eaf2ff";
          ctx.font = "800 7.5px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillText("HOLD", kx + kw / 2, bCy);
        } else if (pInfo && pInfo.kind === "release") {
          ctx.fillStyle = COLORS.releaseOutline;
          ctx.font = "800 7.5px -apple-system, BlinkMacSystemFont, sans-serif";
          ctx.fillText("REL", kx + kw / 2, bCy);
        } else if (startBadges.has(k.midi)) {
          const sb = startBadges.get(k.midi);
          const r = Math.min(8.5, kw * 0.42);
          ctx.fillStyle = sb.hand === "left" ? COLORS.lh : COLORS.rh;
          ctx.beginPath(); ctx.arc(kx + kw / 2, bCy, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.font = `700 ${Math.round(r * 1.25)}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.fillText(String(sb.finger), kx + kw / 2, bCy + 0.5);
        }
      }
    }
  }

  global.PianoRenderer = PianoRenderer;
})(typeof window !== "undefined" ? window : globalThis);
