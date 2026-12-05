/**
 * app.js — Interactive Piano Teacher main controller.
 *
 * Shared Web Audio Clock architecture:
 * - Audio scheduling and Canvas rendering share a single authoritative AudioContext clock
 * - Zero drift, zero hanging notes, zero duplicate notes across pause/seek/speed/loop
 * - Full Step-by-Step mode (Press / Hold / Release + optional sound + hand-shift diagrams)
 * - Hideable upper-right floating control menu (zero permanent bars or space below keyboard)
 */
(function (global) {
  "use strict";

  const Geom = global.PianoGeom;
  const AudioEngine = global.PianoAudioEngine;
  const Renderer = global.PianoRenderer;
  const MidiParser = global.PianoMidiParser;

  class PianoTeacherApp {
    constructor() {
      this.audio = new AudioEngine();
      this.canvas = document.getElementById("piano-canvas");
      this.renderer = new Renderer(this.canvas);
      this.sheet = global.SheetView ? new global.SheetView(this) : null;
      this.guide = new global.StartHereGuide(document.getElementById("modal-guide"), this.audio);
      this.shiftModal = new global.ShiftDiagramModal(document.getElementById("modal-shift"));
      this.fingeringEditor = new global.NoteFingeringEditor(
        document.getElementById("modal-fingering"),
        (editedNote) => this._onNoteEdited(editedNote),
        () => { this.selectedNoteId = null; }
      );
      this.audio.onInterrupted = () => {
        if (this.isPlaying || this.countInActive) {
          this.pause();
          this._toast("Audio paused by system interruption — tap Play to resume.");
        }
      };

      // Core state
      this.dataset = null;
      this.songLibrary = [];
      this.currentSongId = null;
      this.totalDurationSec = 10;
      this.songTime = 0;
      this.practicePage = null;
      this.isPlaying = false;
      this.speed = 1.0;                 // 0.25 .. 3.0
      this.visibleWindowSec = 3.6;      // 2.0 .. 6.0

      // Shared audio clock anchors
      this.playAnchorAudioTime = 0;
      this.playAnchorSongTime = 0;
      this.nextScheduleIdx = 0;
      this.metroBeatTimes = []; // [{ timeSec, accented }] derived from measures (supports variable tempo!)
      this.nextMetroIdx = 0;
      this.countInActive = false;
      this.countInBeat = null;
      this.countInTimers = [];

      // Hand controls
      this.showLeft = true;
      this.showRight = true;
      this.soundLeft = true;
      this.soundRight = true;

      // Metronome & count-in
      this.metronomeEnabled = false;
      this.countInEnabled = false;

      // A-B Loop
      this.loopEnabled = false;
      this.loopA = null;
      this.loopB = null;

      // Step-by-step mode
      this.stepMode = false;
      this.stepSound = true;
      this.stepEventIdx = 0;
      this.events = [];
      this.stepState = null;

      // Fingering edit mode
      this.editMode = false;
      this.selectedNoteId = null;

      // UI visibility
      this.controlsVisible = false;   // side menu open?
      this.showStartPositions = true;
      this.handPreview = null;
      this.handPreviewRequested = false;
      this.handPreviewLoading = null;
      this.handPreviewFailed = false;
      this.handDataRevision = 0;
      this.kbRangeMode = "auto"; // "auto" | "61" | "88"

      // Keyboard drag-to-pan tracking
      this._dragPan = { active: false, startX: 0, moved: false };
      this._rafId = null;
      this._schedTimer = null;

      this._bindUI();
      this._bindCanvasInteractions();
      this._bindGlobalEvents();

      // Load initial dataset (always synced with default_song.js), then load song library if served over HTTP
      if (global.DEFAULT_SONG_DATA) {
        this.loadDataset(JSON.parse(JSON.stringify(global.DEFAULT_SONG_DATA)));
      }
      this._loadSongLibrary();
      this.renderer.resize();
      this._startLoop();
    }

    async _loadSongLibrary() {
      try {
        const res = await fetch("songs/library.json", { cache: "no-store" });
        if (!res.ok) return;
        const list = await res.json();
        if (!Array.isArray(list) || !list.length) return;
        this.songLibrary = list;
        const row = document.getElementById("song-picker-row");
        const sel = document.getElementById("sel-song");
        if (sel) {
          sel.innerHTML = "";
          for (const item of list) {
            const opt = document.createElement("option");
            opt.value = item.id;
            opt.textContent = item.title;
            sel.appendChild(opt);
          }
        }
        if (row) row.style.display = "";

        let savedId = null;
        try { savedId = localStorage.getItem("pianoLastSongId"); } catch (_) {}
        const match = list.find(s => s.id === savedId);
        const currentTitle = this.dataset?.title;
        const defaultMatch = list.find(s => s.title === currentTitle) || list[0];

        if (match && match.id !== defaultMatch.id) {
          await this.loadLibrarySong(match.id, true);
        } else {
          this.currentSongId = defaultMatch.id;
          if (sel) sel.value = defaultMatch.id;
          this._renderSongCards();
          if (this._applySavedFingeringEdits(this.dataset, defaultMatch.id)) {
            if (MidiParser && MidiParser.recomputeShiftsAndStarts) {
              MidiParser.recomputeShiftsAndStarts(this.dataset, false);
            }
            this._rebuildEvents();
            this._updateStepState(false);
          }
        }
      } catch (_) {
        // Offline / file:// fallback: keep default_song.js without library picker
      }
    }

    async loadLibrarySong(songId, silent = false) {
      const entry = this.songLibrary.find(s => s.id === songId);
      if (!entry) return;
      try {
        const res = await fetch(entry.file, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ds = await res.json();
        this.currentSongId = entry.id;
        try { localStorage.setItem("pianoLastSongId", entry.id); } catch (_) {}
        if (this._applySavedFingeringEdits(ds, entry.id) && MidiParser && MidiParser.recomputeShiftsAndStarts) {
          MidiParser.recomputeShiftsAndStarts(ds, false);
        }
        this.loadDataset(ds);
        const sel = document.getElementById("sel-song");
        if (sel) sel.value = entry.id;
        this._renderSongCards();
        if (!silent) this._toast(`Loaded: ${ds.title}`);
      } catch (err) {
        this._toast(`Could not load song: ${err.message}`);
      }
    }

    _renderSongCards() {
      const box = document.getElementById("song-card-list");
      if (!box) return;
      if (!this.songLibrary.length) {
        box.innerHTML = `<div style="font-size:12px;color:#9aa5b8;padding:6px 2px;">Use Import MIDI / JSON below to load another song.</div>`;
        return;
      }
      box.innerHTML = this.songLibrary.map(item => {
        const active = item.id === this.currentSongId;
        const meta = [
          item.measures ? `${item.measures} bars` : null,
          item.notes ? `${item.notes} notes` : null,
        ].filter(Boolean).join(" · ");
        return `<button class="song-card${active ? " active" : ""}" data-song-id="${this._escapeHtml(item.id)}">
          <div>
            <div class="song-card-title">${this._escapeHtml(item.title)}</div>
            <div class="song-card-meta">${this._escapeHtml(meta)}</div>
          </div>
          <span class="song-card-check">${active ? "✓" : ""}</span>
        </button>`;
      }).join("");
      box.querySelectorAll(".song-card").forEach(btn => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.songId;
          document.getElementById("modal-library").classList.add("hidden");
          if (id && id !== this.currentSongId) {
            await this.loadLibrarySong(id);
          }
        });
      });
    }

    _applySavedFingeringEdits(ds, songId) {
      if (!ds || !songId || !Array.isArray(ds.notes)) return false;
      try {
        const raw = localStorage.getItem(`pianoEdits:${songId}`);
        if (!raw) return false;
        const edits = JSON.parse(raw);
        let changed = false;
        for (const n of ds.notes) {
          const e = edits[n.id];
          if (e) {
            if (e.hand) n.hand = e.hand;
            if (e.finger) n.finger = e.finger;
            if (e.fingering_status) n.fingering_status = e.fingering_status;
            changed = true;
          }
        }
        return changed;
      } catch (_) {
        return false;
      }
    }

    _saveFingeringEdit(note) {
      if (!this.currentSongId || !note) return;
      try {
        const key = `pianoEdits:${this.currentSongId}`;
        const edits = JSON.parse(localStorage.getItem(key) || "{}");
        edits[note.id] = {
          hand: note.hand,
          finger: note.finger,
          fingering_status: note.fingering_status,
        };
        localStorage.setItem(key, JSON.stringify(edits));
      } catch (_) {}
    }

    // -----------------------------------------------------------------------
    // Dataset loading & initialization
    // -----------------------------------------------------------------------

    loadDataset(ds) {
      this.stopAndReset(false);
      this.dataset = ds;
      const notes = ds.notes || [];
      const maxEnd = notes.length
        ? Math.max(...notes.map(n => Math.max(n.start_sec + n.duration_sec, n.sustain_end_sec || 0)))
        : 4;
      const lastMeasEnd = ds.measures && ds.measures.length
        ? ds.measures[ds.measures.length - 1].end_sec
        : maxEnd;
      this.totalDurationSec = Math.max(maxEnd, lastMeasEnd, 1.0);
      this.songTime = 0;
      this.loopEnabled = false;
      this.loopA = null;
      this.loopB = null;
      this.selectedNoteId = null;

      // Auto-select keyboard range: default 61 keys (C2..C7), auto-expand to 88 if song exceeds C2..C7
      this._applyKeyboardRange();
      this._buildMetronomeGrid();
      this._rebuildEvents();
      this._populateSongUI();
      this._updateStepState(false);
      this._syncUI();
    }

    _buildMetronomeGrid() {
      this.metroBeatTimes = [];
      if (!this.dataset || !this.dataset.measures) return;
      const ts = this.dataset.time_signature || { numerator: 4, denominator: 4 };
      const beatsPerMeas = Math.max(1, Math.round(ts.numerator * (4 / ts.denominator)));
      for (const m of this.dataset.measures) {
        const dur = Math.max(0.05, m.end_sec - m.start_sec);
        const step = dur / beatsPerMeas;
        for (let b = 0; b < beatsPerMeas; b++) {
          this.metroBeatTimes.push({
            timeSec: m.start_sec + b * step,
            accented: b === 0,
          });
        }
      }
    }

    _applyKeyboardRange() {
      if (!this.dataset) return;
      const minM = this.dataset.recommended_keyboard ? this.dataset.recommended_keyboard.song_min_midi : 36;
      const maxM = this.dataset.recommended_keyboard ? this.dataset.recommended_keyboard.song_max_midi : 96;
      let target;
      if (this.kbRangeMode === "88") {
        target = Geom.RANGE_88;
      } else if (this.kbRangeMode === "61") {
        // Still auto-expand if song has notes outside C2..C7 so no note is ever hidden off-screen
        target = Geom.chooseKeyboardRange(minM, maxM, true);
      } else {
        target = Geom.chooseKeyboardRange(minM, maxM, true);
      }
      this.renderer.setRange(target[0], target[1]);
      const sel = document.getElementById("sel-kbrange");
      if (sel) sel.value = (target[0] === 21 && target[1] === 108) ? "88" : "61";
    }

    _rebuildEvents() {
      this.handDataRevision++;
      if (!this.dataset) { this.events = []; return; }
      const filtered = this.dataset.notes.filter(n =>
        (n.hand === "left" && this.showLeft) || (n.hand === "right" && this.showRight)
      );
      this.events = Geom.groupOnsetEvents(filtered, 0.015);
      if (!this.events.length) {
        this.stepEventIdx = 0;
        return;
      }
      // Keep position anchored near current songTime when switching Both / RH / LH
      let nearest = 0;
      for (let i = 0; i < this.events.length; i++) {
        if (this.events[i].timeSec >= this.songTime - 0.02) { nearest = i; break; }
        nearest = i;
      }
      this.stepEventIdx = nearest;
    }

    _populateSongUI() {
      const ds = this.dataset;
      const isDemo = Boolean(ds.source && ds.source.type === "original_demo");
      document.getElementById("ui-song-title").innerHTML =
        (isDemo ? `<span class="badge-demo">DEMO</span>` : "") + this._escapeHtml(ds.title);
      const pillTitle = document.getElementById("ui-song-title-pill");
      if (pillTitle) pillTitle.textContent = ds.title || "Untitled";
      this._renderSongCards();
      // Populate phrase selector
      const pSel = document.getElementById("sel-phrase");
      pSel.innerHTML = ds.phrases.map(p =>
        `<option value="${p.id}">${this._escapeHtml(p.name)}</option>`
      ).join("");

      // Populate measure selector
      const mSel = document.getElementById("sel-measure");
      mSel.innerHTML = ds.measures.map(m =>
        `<option value="${m.measure}">m.${m.measure}</option>`
      ).join("");

      const scrub = document.getElementById("rng-seek");
      scrub.min = 0;
      scrub.max = this.totalDurationSec.toFixed(3);
      scrub.value = 0;
    }

    _keyAtMeasure(measure) {
      return (measure && measure.key_signature) || this.dataset?.key_signature ||
        { tonic: "E♭", mode: "major", prefer_flats: false };
    }

    _showSongKey(key) {
      const ds = this.dataset;
      if (!ds) return;
      const bpm = ds.tempo_map && ds.tempo_map.length ? ds.tempo_map[0].bpm : 80;
      const subtitle = document.getElementById("ui-song-sub");
      const text = `${key.tonic} ${key.mode} · ${bpm} BPM · ${ds.notes.length} notes`;
      if (subtitle.textContent !== text) subtitle.textContent = text;
    }

    _measureAt(time) {
      return this.dataset?.measures.find(m => m.start_sec <= time && time < m.end_sec) ||
        this.dataset?.measures[this.dataset.measures.length - 1];
    }

    // -----------------------------------------------------------------------
    // Shared Audio Clock & Scheduler
    // -----------------------------------------------------------------------

    async play() {
      if (!this.dataset) return;
      if (this.stepMode) {
        this.stepMode = false;
        this._syncUI();
      }
      const audioOk = await this.audio.unlock();
      if (!audioOk) {
        // Safari refused to start sound: do not pretend to play.
        this._toast("Sound did not start. Tap Play again.");
        this._syncUI();
        return;
      }
      this._cancelCountIn();
      this.practicePage = null;

      if (this.songTime >= this.totalDurationSec - 0.05) {
        this.songTime = this.loopEnabled && this.loopA !== null ? this.loopA : 0;
      }

      if (this.countInEnabled) {
        this._startCountInThenPlay();
      } else {
        this._beginPlaybackAt(this.songTime);
      }
    }

    _startCountInThenPlay() {
      const ts = this.dataset.time_signature || { numerator: 4, denominator: 4 };
      const bpm = this._getBpmAtTime(this.songTime);
      const beatWallSec = (60.0 / bpm) / this.speed;
      const nBeats = ts.numerator;
      this.countInActive = true;
      this.isPlaying = false;
      this._syncUI();

      const t0 = this.audio.now + 0.05;
      const exactStartAudioTime = t0 + nBeats * beatWallSec;
      for (let i = 0; i < nBeats; i++) {
        this.audio.scheduleClick(t0 + i * beatWallSec, i === 0);
        const id = setTimeout(() => {
          if (!this.countInActive) return;
          this.countInBeat = i + 1;
        }, Math.max(0, Math.round((i * beatWallSec + 0.02) * 1000)));
        this.countInTimers.push(id);
      }
      // Fire slightly early so lookahead schedules Beat 1 at the EXACT AudioContext timestamp!
      const wakeMs = Math.max(0, Math.round((nBeats * beatWallSec - 0.03) * 1000));
      const finishId = setTimeout(() => {
        if (!this.countInActive) return;
        this.countInActive = false;
        this.countInBeat = null;
        this._beginPlaybackAt(this.songTime, exactStartAudioTime);
      }, wakeMs);
      this.countInTimers.push(finishId);
    }

    _cancelCountIn() {
      const wasActive = this.countInActive;
      this.countInActive = false;
      this.countInBeat = null;
      for (const id of this.countInTimers) clearTimeout(id);
      this.countInTimers = [];
      if (wasActive) this.audio.stopAll();
    }

    _beginPlaybackAt(targetSongTime, exactAnchorAudioTime = null) {
      if (exactAnchorAudioTime === null) {
        this.audio.stopAll();
      }
      this.songTime = Math.max(0, Math.min(this.totalDurationSec, targetSongTime));
      this.playAnchorAudioTime = exactAnchorAudioTime !== null ? exactAnchorAudioTime : (this.audio.now + 0.02);
      this.playAnchorSongTime = this.songTime;
      this._resetSchedulePointers(this.songTime);
      this.isPlaying = true;
      this._scheduleLookahead();
      this._syncUI();
    }

    pause() {
      this._cancelCountIn();
      if (this.isPlaying) {
        this.songTime = this._computeCurrentSongTime();
        this.isPlaying = false;
      }
      this.audio.stopAll();
      this._syncUI();
    }

    stopAndReset(keepLoop = true) {
      this.pause();
      if (!keepLoop) {
        this.loopEnabled = false;
        this.loopA = null;
        this.loopB = null;
      }
      this.seekTo(this.loopEnabled && this.loopA !== null ? this.loopA : 0);
    }

    restartPhrase() {
      const p = this._getCurrentPhrase();
      if (p) this.seekTo(p.start_sec);
      else this.seekTo(0);
    }

    seekTo(sec, page = null) {
      this.practicePage = page;
      const wasPlaying = this.isPlaying;
      this._cancelCountIn();
      this.audio.stopAll();
      this.songTime = Math.max(0, Math.min(this.totalDurationSec, Number(sec)));
      if (wasPlaying) {
        this._beginPlaybackAt(this.songTime);
      } else {
        this._resetSchedulePointers(this.songTime);
        // Sync nearest step event index
        if (this.events.length) {
          let best = 0;
          for (let i = 0; i < this.events.length; i++) {
            if (this.events[i].timeSec <= this.songTime + 0.02) best = i;
            else break;
          }
          this.stepEventIdx = best;
          if (this.stepMode) this._updateStepState(false, Boolean(page));
        }
        this._syncUI();
      }
    }

    setSpeed(newSpeed) {
      const clamped = Math.max(0.25, Math.min(3.0, Number(newSpeed)));
      if (Math.abs(clamped - this.speed) < 0.001) return;
      if (this.countInActive) {
        this._cancelCountIn();
        this.speed = clamped;
        this._startCountInThenPlay();
      } else if (this.isPlaying) {
        // Re-anchor smoothly without drift, skipped notes, or duplicates
        const curr = this._computeCurrentSongTime();
        this.speed = clamped;
        this._beginPlaybackAt(curr);
      } else {
        this.speed = clamped;
      }
      this._syncUI();
    }

    _computeCurrentSongTime() {
      if (!this.isPlaying) return this.songTime;
      const elapsedWall = Math.max(0, this.audio.now - this.playAnchorAudioTime);
      return Math.max(0, this.playAnchorSongTime + elapsedWall * this.speed);
    }

    _resetMetronomePointer(fromSongTime) {
      let idx = 0;
      while (idx < this.metroBeatTimes.length && this.metroBeatTimes[idx].timeSec < fromSongTime - 0.005) {
        idx++;
      }
      this.nextMetroIdx = idx;
    }

    _resetSchedulePointers(fromSongTime) {
      if (!this.dataset) return;
      const notes = this.dataset.notes;
      let idx = 0;
      while (idx < notes.length) {
        const note = notes[idx];
        if (note.start_sec + (note.attack_delay_sec || 0) >= fromSongTime - 0.005) break;
        idx++;
      }
      this.nextScheduleIdx = idx;
      this._resetMetronomePointer(fromSongTime);
    }

    _getBpmAtTime(tSec) {
      if (!this.dataset || !this.dataset.tempo_map || !this.dataset.tempo_map.length) return 80;
      let bpm = this.dataset.tempo_map[0].bpm;
      for (const tm of this.dataset.tempo_map) {
        if (tm.time_sec <= tSec + 1e-6) bpm = tm.bpm;
        else break;
      }
      return bpm;
    }

    _getCurrentPhrase() {
      if (!this.dataset || !this.dataset.phrases.length) return null;
      for (const p of this.dataset.phrases) {
        if (this.songTime >= p.start_sec - 0.02 && this.songTime < p.end_sec - 0.01) return p;
      }
      return this.dataset.phrases[0];
    }

    _scheduleLookahead() {
      if (!this.isPlaying || !this.dataset) return;
      const curr = this._computeCurrentSongTime();

      // Handle A-B loop boundary cleanly
      if (this.loopEnabled && this.loopA !== null && this.loopB !== null && this.loopB > this.loopA + 0.05) {
        if (curr >= this.loopB) {
          this._beginPlaybackAt(this.loopA);
          return;
        }
      }

      // End of piece
      if (curr >= this.totalDurationSec + 0.35) {
        this.pause();
        this.songTime = this.totalDurationSec;
        this._syncUI();
        return;
      }

      const lookaheadWall = 0.14;
      const horizonSong = curr + lookaheadWall * this.speed;
      // Strictly exclude notes & clicks at or beyond loopB so wrap never plays a clipped bleep!
      const maxSong = (this.loopEnabled && this.loopB !== null)
        ? Math.min(horizonSong, this.loopB - 1e-4)
        : horizonSong;
      const notes = this.dataset.notes;

      while (this.nextScheduleIdx < notes.length) {
        const n = notes[this.nextScheduleIdx];
        if (n.start_sec > maxSong) break;
        this.nextScheduleIdx++;

        // Respect independent hand sound toggles
        if (n.hand === "left" && !this.soundLeft) continue;
        if (n.hand === "right" && !this.soundRight) continue;

        const attack = n.start_sec + (n.attack_delay_sec || 0);
        if (attack < this.playAnchorSongTime - 0.005) continue;
        if (this.loopEnabled && this.loopB !== null && attack >= this.loopB) continue;
        const audioStart = this.playAnchorAudioTime + (attack - this.playAnchorSongTime) / this.speed;
        const soundEnd = Math.max(n.start_sec + n.duration_sec, n.sustain_end_sec || (n.start_sec + n.duration_sec));
        const clippedEnd = (this.loopEnabled && this.loopB !== null) ? Math.min(soundEnd, this.loopB) : soundEnd;
        const durWall = Math.max(0.05, (clippedEnd - attack) / this.speed);
        this.audio.scheduleNote(n.midi, n.velocity || 80, audioStart, durWall);
      }

      // Optional metronome (uses measure-derived beat grid to support variable-tempo maps!)
      if (this.metronomeEnabled) {
        while (this.nextMetroIdx < this.metroBeatTimes.length) {
          const bObj = this.metroBeatTimes[this.nextMetroIdx];
          if (bObj.timeSec > maxSong) break;
          this.nextMetroIdx++;
          const audioStart = this.playAnchorAudioTime + (bObj.timeSec - this.playAnchorSongTime) / this.speed;
          this.audio.scheduleClick(audioStart, bObj.accented);
        }
      }
    }

    // -----------------------------------------------------------------------
    // Step-by-step beginner mode
    // -----------------------------------------------------------------------

    setStepMode(enabled) {
      this.stepMode = Boolean(enabled);
      if (this.stepMode) {
        this.pause();
        this._rebuildEvents();
        // Snap to nearest event at or after current songTime
        let idx = 0;
        for (let i = 0; i < this.events.length; i++) {
          if (this.events[i].timeSec >= this.songTime - 0.02) { idx = i; break; }
          idx = i;
        }
        this.stepEventIdx = idx;
        this._updateStepState(false);
      } else {
        this.stepState = null;
        this._renderStepHud();
      }
      this._syncUI();
    }

    async stepEvent(delta) {
      if (!this.events.length) return;
      if (!this.stepMode) {
        // Also works cleanly as Prev/Next note-event navigation outside step mode!
        this.pause();
        let idx = this.stepEventIdx;
        if (delta > 0) {
          idx = this.events.findIndex(e => e.timeSec > this.songTime + 0.02);
          if (idx === -1) idx = this.events.length - 1;
        } else {
          idx = 0;
          for (let i = this.events.length - 1; i >= 0; i--) {
            if (this.events[i].timeSec < this.songTime - 0.02) { idx = i; break; }
          }
        }
        this.stepEventIdx = idx;
        this.songTime = this.events[idx].timeSec;
        if (this.stepSound) {
          await this.audio.unlock();
          this._playEventSound(this.events[idx]);
        }
        this._syncUI();
        return;
      }

      const nextIdx = Math.max(0, Math.min(this.events.length - 1, this.stepEventIdx + delta));
      this.stepEventIdx = nextIdx;
      this._updateStepState(true);
    }

    async replayCurrentStep() {
      if (!this.events.length) return;
      const ev = this.events[this.stepEventIdx];
      await this.audio.unlock();
      this._playEventSound(ev);
    }

    _playEventSound(ev) {
      if (!ev) return;
      this.audio.stopAll();
      const t0 = this.audio.now + 0.01;
      for (const n of ev.notes) {
        if (n.hand === "left" && !this.soundLeft) continue;
        if (n.hand === "right" && !this.soundRight) continue;
        const dur = Math.max(0.35, Math.min(2.2, n.duration_sec / this.speed));
        const delay = (n.attack_delay_sec || 0) / this.speed;
        this.audio.scheduleNote(n.midi, n.velocity || 82, t0 + delay, dur - delay);
      }
    }

    _updateStepState(playSound, keepSongTime = false) {
      if (!keepSongTime) this.practicePage = null;
      if (!this.stepMode || !this.events.length) {
        this.stepState = null;
        this._renderStepHud();
        return;
      }
      const ev = this.events[this.stepEventIdx];
      const prevEv = this.stepEventIdx > 0 ? this.events[this.stepEventIdx - 1] : null;
      if (!keepSongTime) this.songTime = ev.timeSec;

      const visNotes = this.dataset.notes.filter(n =>
        (n.hand === "left" && this.showLeft) || (n.hand === "right" && this.showRight)
      );
      const pressNotes = ev.notes;
      const pressIds = new Set(pressNotes.map(n => n.id));
      const holdNotes = visNotes.filter(n =>
        !pressIds.has(n.id) &&
        n.start_sec < ev.timeSec - 0.015 &&
        (n.start_sec + n.duration_sec) > ev.timeSec + 0.015
      );
      const holdMidis = new Set(holdNotes.map(n => n.midi));
      const pressMidis = new Set(pressNotes.map(n => n.midi));
      const releaseNotes = prevEv
        ? visNotes.filter(n => {
            const wasActivePrev = n.start_sec <= prevEv.timeSec + 0.015 && (n.start_sec + n.duration_sec) > prevEv.timeSec + 0.015;
            const endedByNow = (n.start_sec + n.duration_sec) <= ev.timeSec + 0.02;
            return wasActivePrev && endedByNow && !holdMidis.has(n.midi) && !pressMidis.has(n.midi);
          })
        : [];

      const shiftNotes = pressNotes.filter(n => n.hand_shift);
      this.stepState = { event: ev, pressNotes, holdNotes, releaseNotes, shiftNotes };

      if (playSound && this.stepSound) {
        this.audio.unlock().then(() => this._playEventSound(ev));
      }
      this._renderStepHud();
      this._syncUI();
    }

    _renderStepHud() {
      const hud = document.getElementById("step-hud");
      if (!this.stepMode || !this.stepState) {
        hud.classList.add("hidden");
        return;
      }
      hud.classList.remove("hidden");
      const { event, pressNotes, holdNotes, releaseNotes, shiftNotes } = this.stepState;
      document.getElementById("step-counter").textContent =
        `Step ${this.stepEventIdx + 1}/${this.events.length} · m.${event.measure} (${event.phraseId})`;

      const fmtList = (arr) => arr.map(n =>
        `${n.hand === "left" ? "LH" : "RH"} ${n.pitch} (F${n.finger})`
      ).join(", ");

      document.getElementById("step-press").innerHTML =
        `<span class="tag-press">PRESS:</span> ${this._escapeHtml(fmtList(pressNotes))}`;
      document.getElementById("step-hold").innerHTML = holdNotes.length
        ? `<span class="tag-hold">KEEP HOLDING:</span> ${this._escapeHtml(fmtList(holdNotes))}`
        : "";
      document.getElementById("step-rel").innerHTML = releaseNotes.length
        ? `<span class="tag-rel">RELEASE:</span> ${this._escapeHtml(releaseNotes.map(n => n.pitch).join(", "))}`
        : "";

      const shBox = document.getElementById("step-shift-box");
      if (shiftNotes && shiftNotes.length) {
        shBox.innerHTML = `<div class="row">${shiftNotes.map((sn, i) =>
          `<button class="tag-shift" data-sidx="${i}">Move: ${this._escapeHtml(sn.hand_shift.label)}</button>`
        ).join("")}</div>`;
        shBox.querySelectorAll(".tag-shift").forEach(btn => {
          btn.addEventListener("click", () => {
            const sn = shiftNotes[Number(btn.dataset.sidx)];
            if (sn) this._showShiftDiagram(sn);
          });
        });
      } else {
        shBox.innerHTML = "";
      }
    }

    // -----------------------------------------------------------------------
    // Fingering Edit & Dataset Export
    // -----------------------------------------------------------------------

    _onNoteEdited(editedNote) {
      if (MidiParser && MidiParser.recomputeShiftsAndStarts) {
        MidiParser.recomputeShiftsAndStarts(this.dataset, false);
      }
      this._saveFingeringEdit(editedNote);
      this._rebuildEvents();
      this._updateStepState(false);
      this._toast(`Updated ${editedNote.pitch} → ${editedNote.hand === "left" ? "LH" : "RH"} F${editedNote.finger} (${editedNote.fingering_status})`);
    }

    exportEditedJson() {
      if (!this.dataset) return;
      const blob = new Blob([JSON.stringify(this.dataset, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const titleSlug = (this.dataset.title || "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
      const slug = this.currentSongId || titleSlug || "piano_song";
      a.download = `${slug}_edited.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this._toast("Downloaded dataset JSON — run import_song.py to regenerate matching PDFs.");
    }

    // -----------------------------------------------------------------------
    // Render & Scheduler Loop
    // -----------------------------------------------------------------------

    _startLoop() {
      const tick = (now) => {
        if (this.isPlaying) {
          this.songTime = this._computeCurrentSongTime();
          this._scheduleLookahead();
          this._updateTimeline();
        }

        const key = this._keyAtMeasure(this._measureAt(this.songTime));
        this._showSongKey(key);
        const displayTime = this._pageDisplayTime(now);
        if (this.sheet) {
          if (this.sheet.songId !== this.currentSongId) this.sheet.setSong(this.currentSongId);
          this.sheet.update(this.songTime);
        }
        this.renderer.render({
          dataset: this.dataset,
          preferFlats: Boolean(key.prefer_flats),
          songTime: displayTime,
          pageStart: this.practicePage?.start,
          pageMeasure: this.practicePage?.measure,
          pageMoving: Boolean(this.practicePage && now < this.practicePage.startedAt + this.practicePage.duration),
          nextPage: this.isPlaying || this.countInActive ? null : this._nextPageCached(),
          visibleWindowSec: this.practicePage?.window || this.visibleWindowSec,
          showLeft: this.showLeft,
          showRight: this.showRight,
          isPlaying: this.isPlaying,
          stepMode: this.stepMode,
          stepState: this.stepState,
          loopEnabled: this.loopEnabled,
          loopA: this.loopA,
          loopB: this.loopB,
          editMode: this.editMode,
          selectedNoteId: this.selectedNoteId,
          showStartPositions: this.showStartPositions,
          countInBeat: this.countInBeat,
        });

        if (this.handPreview && this.handPreviewRequested && this.viewMode !== "sheet" && this.dataset) {
          try {
            this.handPreview.update({
              dataset: this.dataset,
              revision: this.handDataRevision,
              layout: this.renderer.layout,
              time: this.songTime,
              step: this.stepMode && !this.practicePage ? this.stepState : null,
              left: this.showLeft,
              right: this.showRight,
              playing: this.isPlaying,
              speed: this.speed,
            });
          } catch (_) {
            this._showHandPreviewFailure();
          }
        }

        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);

      // Backup timer keeps lookahead fed if browser throttles rAF briefly
      this._schedTimer = setInterval(() => {
        if (this.isPlaying) this._scheduleLookahead();
      }, 45);
    }

    // -----------------------------------------------------------------------
    // UI Binding
    // -----------------------------------------------------------------------

    _bindUI() {
      const $ = (id) => document.getElementById(id);

      // View: falling notes / score + notes / score only (remembered on this device)
      let view = "notes";
      try { view = localStorage.getItem("pianoView") || "notes"; } catch (_) {}
      const handsToggle = $("chk-show-3d-hands");
      try { this.handPreviewRequested = localStorage.getItem("piano3dHands") === "on"; } catch (_) {}
      handsToggle.addEventListener("change", () => this._setHandPreviewRequested(handsToggle.checked));
      $("btn-3d-hands").addEventListener("click", () =>
        this._setHandPreviewRequested(this.viewMode === "sheet" || !this.handPreviewRequested));
      this.setView(view);
      document.querySelectorAll(".view-seg button").forEach(b => {
        b.addEventListener("click", () => this.setView(b.dataset.view));
      });

      // Page of bars back / forward (used to be the swipe gesture)
      $("btn-page-prev").addEventListener("click", () => this._turnPage(-1));
      $("btn-page-next").addEventListener("click", () => this._turnPage(1));

      // Print the score (the browser's print dialog can also save it as PDF)
      $("btn-print-score").addEventListener("click", async () => {
        if (this.viewMode === "notes") this.setView("sheet");
        this.closePanel();
        if (this.sheet) await this.sheet.ensureRendered();
        setTimeout(() => global.print(), 150);
      });

      // Side menu: close button, edge handle, swipe gestures (see _bindEdgeSwipe)
      $("btn-panel-close").addEventListener("click", () => this.closePanel());

      // Song library switcher
      const selSong = $("sel-song");
      if (selSong) {
        selSong.addEventListener("change", (e) => {
          this.loadLibrarySong(e.target.value);
        });
      }

      // Play / Pause / Restart
      $("btn-play").addEventListener("click", () => {
        if (this.isPlaying || this.countInActive) this.pause();
        else this.play();
      });
      $("btn-restart").addEventListener("click", () => this.stopAndReset(true));
      $("btn-restart-phrase").addEventListener("click", () => this.restartPhrase());
      $("btn-prev-event").addEventListener("click", () => this.stepEvent(-1));
      $("btn-next-event").addEventListener("click", () => this.stepEvent(1));

      // Step-by-step mode toggle + HUD controls
      $("btn-step-mode").addEventListener("click", () => this.setStepMode(!this.stepMode));
      $("btn-hud-prev").addEventListener("click", () => this.stepEvent(-1));
      $("btn-hud-next").addEventListener("click", () => this.stepEvent(1));
      $("btn-hud-hear").addEventListener("click", () => this.replayCurrentStep());
      $("btn-hud-exit").addEventListener("click", () => this.setStepMode(false));
      $("chk-step-sound").addEventListener("change", (e) => { this.stepSound = e.target.checked; });

      // Speed slider (25%–300%) + presets (50%, 100%, 200%)
      // While dragging, only update the label; apply on release so held notes are not cut on every step.
      $("rng-speed").addEventListener("input", (e) => { $("val-speed").textContent = `${e.target.value}%`; });
      $("rng-speed").addEventListener("change", (e) => this.setSpeed(Number(e.target.value) / 100));
      document.querySelectorAll(".btn-speed-preset").forEach(btn => {
        btn.addEventListener("click", () => this.setSpeed(Number(btn.dataset.speed) / 100));
      });

      // Seek scrubber, Phrase selector, Measure selector
      $("rng-seek").addEventListener("input", (e) => this.seekTo(Number(e.target.value)));
      $("rng-seek").addEventListener("pointerdown", () => { this._scrubbing = true; });
      global.addEventListener("pointerup", () => { this._scrubbing = false; });
      $("sel-phrase").addEventListener("change", (e) => {
        const p = this.dataset.phrases.find(x => x.id === e.target.value);
        if (p) this.seekTo(p.start_sec);
      });
      $("sel-measure").addEventListener("change", (e) => {
        const m = this.dataset.measures.find(x => x.measure === Number(e.target.value));
        if (m) this.seekTo(m.start_sec);
      });

      // Hands mode quick presets + independent sound/visibility toggles
      $("btn-mode-both").addEventListener("click", () => {
        this.showLeft = true; this.showRight = true;
        this.soundLeft = true; this.soundRight = true;
        this._rebuildEvents(); this._updateStepState(false); this._syncUI();
      });
      $("btn-mode-rh").addEventListener("click", () => {
        this.showLeft = false; this.showRight = true;
        this.soundLeft = false; this.soundRight = true;
        this._rebuildEvents(); this._updateStepState(false); this._syncUI();
      });
      $("btn-mode-lh").addEventListener("click", () => {
        this.showLeft = true; this.showRight = false;
        this.soundLeft = true; this.soundRight = false;
        this._rebuildEvents(); this._updateStepState(false); this._syncUI();
      });

      $("chk-vis-lh").addEventListener("change", (e) => {
        this.showLeft = e.target.checked;
        this._rebuildEvents(); this._updateStepState(false); this._syncUI();
      });
      $("chk-vis-rh").addEventListener("change", (e) => {
        this.showRight = e.target.checked;
        this._rebuildEvents(); this._updateStepState(false); this._syncUI();
      });
      $("chk-snd-lh").addEventListener("change", (e) => { this.soundLeft = e.target.checked; });
      $("chk-snd-rh").addEventListener("change", (e) => { this.soundRight = e.target.checked; });

      // A-B Loop
      $("btn-loop-a").addEventListener("click", () => {
        this.loopA = this.songTime;
        if (this.loopB !== null && this.loopB <= this.loopA) this.loopB = null;
        this.loopEnabled = this.loopB !== null;
        this._syncUI();
        this._toast(`Loop A set at ${this._fmtTime(this.loopA)}`);
      });
      $("btn-loop-b").addEventListener("click", () => {
        if (this.loopA === null) this.loopA = 0;
        if (this.songTime > this.loopA + 0.1) {
          this.loopB = this.songTime;
          this.loopEnabled = true;
          this._syncUI();
          this._toast(`Loop active: ${this._fmtTime(this.loopA)} – ${this._fmtTime(this.loopB)}`);
        } else {
          this._toast("Move past Loop A before setting Loop B.");
        }
      });
      $("btn-loop-phrase").addEventListener("click", () => {
        const p = this._getCurrentPhrase();
        if (!p) return;
        this.loopA = p.start_sec;
        this.loopB = p.end_sec;
        this.loopEnabled = true;
        this.seekTo(p.start_sec);
        this._syncUI();
        this._toast(`Looping ${p.id} (m.${p.start_measure}–${p.end_measure})`);
      });
      $("btn-loop-clear").addEventListener("click", () => {
        this.loopEnabled = false; this.loopA = null; this.loopB = null;
        this._syncUI();
      });

      // Audio, metronome, count-in
      $("rng-vol").addEventListener("input", (e) => {
        const v = Number(e.target.value) / 100;
        this.audio.setVolume(v);
        $("val-vol").textContent = `${Math.round(v * 100)}%`;
      });
      $("btn-metro").addEventListener("click", () => {
        this.metronomeEnabled = !this.metronomeEnabled;
        // Only update metronome beat pointer — never rewind nextScheduleIdx (prevents duplicate notes!)
        if (this.isPlaying && this.metronomeEnabled) {
          this._resetMetronomePointer(this._computeCurrentSongTime());
        }
        this._syncUI();
      });
      $("btn-countin").addEventListener("click", () => {
        this.countInEnabled = !this.countInEnabled;
        this._syncUI();
      });

      // View: Time window (density), 61/88 keys, Zoom & Pan
      $("rng-window").addEventListener("input", (e) => {
        this.visibleWindowSec = Number(e.target.value);
        $("val-window").textContent = `${this.visibleWindowSec.toFixed(1)}s`;
        if (this.practicePage) {
          const leadIn = Math.min(0.7, this.visibleWindowSec * 0.35);
          const viewStart = Math.max(0, this.practicePage.start - leadIn);
          const end = this._pageEnd(this.practicePage.start);
          this.practicePage = {
            ...this.practicePage,
            from: viewStart,
            viewStart,
            window: end ? end.start - viewStart : this.visibleWindowSec,
            duration: 0,
          };
        }
      });
      $("sel-kbrange").addEventListener("change", (e) => {
        this.kbRangeMode = e.target.value;
        this._applyKeyboardRange();
        if (e.target.value === "61" && this.renderer.range[0] === 21) {
          this._toast("Kept 88 keys automatically so all notes in this song stay visible.");
        }
      });
      $("rng-zoom").addEventListener("input", (e) => {
        const z = Number(e.target.value);
        this.renderer.setZoom(z);
        $("val-zoom").textContent = `${z.toFixed(1)}×`;
        $("rng-pan").disabled = z <= 1.01;
        $("rng-pan").value = Math.round(this.renderer.panRatio * 100);
      });
      $("rng-pan").addEventListener("input", (e) => {
        this.renderer.setPanRatio(Number(e.target.value) / 100);
      });

      // Quick speed pill on top bar (cycles 50% -> 75% -> 100%)
      const speedCycle = $("btn-speed-cycle");
      if (speedCycle) {
        speedCycle.addEventListener("click", () => {
          const cur = Math.round(this.speed * 100);
          const next = cur === 100 ? 50 : (cur === 50 ? 75 : 100);
          this.setSpeed(next / 100);
        });
      }

      // Song Library sheet
      const songPicker = $("btn-song-picker");
      if (songPicker) {
        songPicker.addEventListener("click", () => {
          this._renderSongCards();
          $("modal-library").classList.remove("hidden");
        });
      }
      const libClose = $("library-close");
      if (libClose) libClose.addEventListener("click", () => $("modal-library").classList.add("hidden"));


      // Segmented Settings tabs (Practice / View / Sound & Edit)
      document.querySelectorAll(".seg-tab").forEach(tab => {
        tab.addEventListener("click", () => {
          const target = tab.dataset.tab;
          document.querySelectorAll(".seg-tab").forEach(t => {
            const on = t.dataset.tab === target;
            t.classList.toggle("active", on);
            t.setAttribute("aria-selected", String(on));
          });
          document.querySelectorAll(".tab-panel").forEach(p => {
            p.classList.toggle("active", p.dataset.panel === target);
          });
        });
      });

      // Start Here guide, Edit Fingering mode, Import MIDI/JSON, Export JSON, Source Info
      $("btn-start-here").addEventListener("click", () => {
        this.pause();
        this.guide.open();
      });
      $("guide-close").addEventListener("click", () => this.guide.close());
      $("shift-close").addEventListener("click", () => this.shiftModal.close());

      $("btn-edit-fingers").addEventListener("click", () => {
        this.editMode = !this.editMode;
        if (this.editMode) this.pause();
        this._syncUI();
      });
      $("btn-exit-edit").addEventListener("click", () => {
        this.editMode = false;
        this.selectedNoteId = null;
        this._syncUI();
      });
      $("btn-export-json").addEventListener("click", () => this.exportEditedJson());

      $("btn-import-file").addEventListener("click", () => {
        $("modal-library").classList.add("hidden");
        $("file-input").click();
      });
      $("file-input").addEventListener("change", (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        this._handleFileImport(file);
        e.target.value = "";
      });

      $("btn-source-info").addEventListener("click", () => this._openSourceModal());
      $("source-close").addEventListener("click", () => $("modal-source").classList.add("hidden"));

      // Close modals on backdrop click
      ["modal-guide", "modal-shift", "modal-fingering", "modal-source", "modal-library"].forEach(id => {
        $(id).addEventListener("click", (e) => {
          if (e.target === $(id)) {
            if (id === "modal-fingering") this.fingeringEditor.close();
            else $(id).classList.add("hidden");
          }
        });
      });
    }

    _showShiftDiagram(note) {
      const measure = this.dataset.measures.find(m => m.measure === note.measure);
      this.shiftModal.show(note, Boolean(this._keyAtMeasure(measure).prefer_flats));
    }

    _bindCanvasInteractions() {
      this.canvas.addEventListener("pointerdown", (e) => {
        this.audio.unlock();   // not awaited, so gesture tracking starts at once

        const shiftNote = this.renderer.hitTestShiftBadge(e.clientX, e.clientY);
        if (this.editMode) {
          if (shiftNote) {
            this.pause();
            this._showShiftDiagram(shiftNote);
            return;
          }
          const hitNote = this.renderer.hitTestNote(e.clientX, e.clientY);
          if (hitNote) {
            this.selectedNoteId = hitNote.id;
            this.fingeringEditor.open(hitNote);
            return;
          }
        }

        // 3. Keyboard region: direct tap-to-play or drag-to-pan when zoomed
        const rect = this.canvas.getBoundingClientRect();
        const y = e.clientY - rect.top;

        // Falling-note area: tap = play / pause. Double-tap the left or right third = skip back / forward.
        // Drags: sideways = seek, up/down = speed. Long press = 2x while held (drag up/down while holding = set speed).
        if (y < this.renderer.strikeY && !this.editMode) {
          if (this._startPlayGesture(e, { shiftNote })) {
            try { this.canvas.setPointerCapture(e.pointerId); } catch (_) {}
          }
          return;
        }
        if (y >= this.renderer.strikeY) {
          if (this.renderer.zoom > 1.01) {
            this._dragPan = { active: true, startX: e.clientX, moved: false };
          }
          const midi = this.renderer.hitTestKey(e.clientX, e.clientY);
          if (midi !== null) {
            this.renderer.manualPressed.set(midi, { hand: midi < 60 ? "left" : "right" });
            this.audio.playImmediate(midi, 86, 0.75);
            setTimeout(() => this.renderer.manualPressed.delete(midi), 320);
          }
        }
      });

      this.canvas.addEventListener("pointermove", (e) => {
        const g = this._noteGesture;
        if (g && e.pointerId === g.pointerId) { this._moveNoteGesture(g, e); return; }
        if (!this._dragPan.active) return;
        const dx = e.clientX - this._dragPan.startX;
        if (Math.abs(dx) > 4) this._dragPan.moved = true;
        if (this._dragPan.moved) {
          this._dragPan.startX = e.clientX;
          this.renderer.panByPixels(dx);
          const panSlider = document.getElementById("rng-pan");
          if (panSlider) panSlider.value = Math.round(this.renderer.panRatio * 100);
        }
      });

      const endPan = () => { this._dragPan.active = false; };
      this.canvas.addEventListener("pointerup", (e) => this._endPlayGesture(e));
      this.canvas.addEventListener("pointerup", endPan);
      this.canvas.addEventListener("pointercancel", (e) => { endPan(); this._cancelPlayGesture(e); });

      // The score uses the same touch rules (up/down there scrolls the score instead of changing speed)
      const pane = document.getElementById("sheet-pane");
      if (pane) {
        pane.addEventListener("pointerdown", (e) => { this.audio.unlock(); this._startPlayGesture(e, { scroll: true }); });
        pane.addEventListener("pointermove", (e) => {
          const g = this._noteGesture;
          if (g && e.pointerId === g.pointerId) this._moveNoteGesture(g, e);
        });
        pane.addEventListener("pointerup", (e) => this._endPlayGesture(e));
        pane.addEventListener("pointercancel", (e) => this._cancelPlayGesture(e));
        // During a long press, stop the score from scrolling so up/down can set the speed (iPad Safari)
        pane.addEventListener("touchmove", (e) => {
          const g = this._noteGesture;
          if (g && (g.mode === "hold" || g.mode === "holdSpeed" || g.mode === "seek")) e.preventDefault();
        }, { passive: false });
      }
    }

    /** One set of touch rules for falling notes and score:
        tap = play/pause · double-tap left/right third = skip 2 s · drag sideways = seek ·
        long press = 2x while held (drag up/down while holding = set speed) · drag up/down = speed (score: scroll). */
    _startPlayGesture(e, opts = {}) {
      if (!e.isPrimary || this.editMode) return false;
      const W = global.innerWidth, H = global.innerHeight;
      const f = e.clientX / W;
      const g = this._noteGesture = {
        pointerId: e.pointerId, x: e.clientX, y: e.clientY, shiftNote: opts.shiftNote || null,
        scroll: Boolean(opts.scroll),
        side: f < 1 / 3 ? -1 : f > 2 / 3 ? 1 : 0,
        mode: null, width: W, height: H,
        startTime: this.isPlaying ? this._computeCurrentSongTime() : this.songTime,
        startSpeed: this.speed, wasPlaying: this.isPlaying,
      };
      // Long press = play at 2x while held (like Bilibili)
      g.holdTimer = setTimeout(() => {
        if (this._noteGesture !== g || g.mode) return;
        g.mode = "hold";
        this.setSpeed(Math.min(3, g.startSpeed * 2));
        if (!this.isPlaying) this.play();
        this._gestureHud(`▶▶ ${Math.round(this.speed * 100)}%`);
        clearTimeout(this._gestureHudTimer);
      }, 450);
      return true;
    }

    _endPlayGesture(e) {
      const g = this._noteGesture;
      if (!g || e.pointerId !== g.pointerId) return;
      this._noteGesture = null;
      clearTimeout(g.holdTimer);
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (g.mode === "hold") {
        this.setSpeed(g.startSpeed);
        if (!g.wasPlaying) this.pause();
        this._gestureHud(`${Math.round(this.speed * 100)}%`);
      } else if (g.mode === "seek") {
        if (g.wasPlaying) this.play();
      } else if (g.mode === "holdSpeed") {
        // keep the speed that was chosen; go back to paused if it was paused
        if (!g.wasPlaying) this.pause();
      } else if (g.mode) {
        // speed drags are already applied
      } else if (Math.abs(dx) < 15 && Math.abs(dy) < 15) {
        if (g.shiftNote) {
          this.pause();
          this._showShiftDiagram(g.shiftNote);
        } else {
          this._handleTapSkip(g.side);
        }
      }
    }

    _cancelPlayGesture(e) {
      const g = this._noteGesture;
      if (g && e.pointerId === g.pointerId) {
        clearTimeout(g.holdTimer);
        if (g.mode === "hold") {
          this.setSpeed(g.startSpeed);
          if (!g.wasPlaying) this.pause();
        } else if (g.mode === "holdSpeed" && !g.wasPlaying) {
          this.pause();
        }
        this._noteGesture = null;
      }
    }

    _pageDisplayTime(now) {
      const page = this.practicePage;
      if (!page) return this.songTime;
      if (!page.duration) return page.viewStart;
      const progress = Math.max(0, Math.min(1, (now - page.startedAt) / page.duration));
      const eased = progress * progress * (3 - 2 * progress);
      return page.from + (page.viewStart - page.from) * eased;
    }

    /** Page stops: every bar start (long bars split), plus the song end as a closing edge. */
    _pageStops() {
      const measures = this.dataset?.measures || [];
      const stops = [];
      for (const measure of measures) {
        const length = measure.end_sec - measure.start_sec;
        // Split only bars longer than the display window so a page cannot skip unseen beats.
        const parts = Math.max(1, Math.ceil(length / this.visibleWindowSec));
        for (let part = 0; part < parts; part++) {
          stops.push({ measure: measure.measure, start: measure.start_sec + length * part / parts });
        }
      }
      const last = measures[measures.length - 1];
      if (last) stops.push({ measure: last.measure + 1, start: last.end_sec, end: true });
      return stops;
    }

    /** The bar line where a page that starts at `start` ends: as many whole bars as fit. */
    _pageEnd(start, stops = this._pageStops()) {
      const leadIn = Math.min(0.7, this.visibleWindowSec * 0.35);
      const room = this.visibleWindowSec * 1.25 - leadIn;   // allow notes to shrink up to 20%
      let end = null;
      for (const stop of stops) {
        if (stop.start <= start + 0.002) continue;
        if (!end || stop.start - start <= room + 0.002) end = stop;
        else break;
      }
      return end;
    }

    /** Where a swipe from `time` lands. Pages meet at bar lines, so no beat is skipped. */
    _pageTarget(dir, time) {
      const stops = this._pageStops();
      if (stops.length < 2) return null;
      if (dir > 0) {
        let end;
        if (this.practicePage) end = this._pageEnd(time, stops);
        else {
          // Paused mid-song: start at the bar cut by the top edge of what is on screen now.
          const leadIn = Math.min(0.7, this.visibleWindowSec * 0.35);
          const reach = time + this.visibleWindowSec - leadIn;
          for (const stop of stops) {
            if (stop.start <= time + 0.002) continue;
            if (!end || stop.start <= reach + 0.002) end = stop;
            else break;
          }
        }
        return end && !end.end ? end : null;
      }
      // Back: the earliest bar whose page still reaches the current start.
      let target = null;
      for (let i = stops.length - 1; i >= 0; i--) {
        const stop = stops[i];
        if (stop.end || stop.start >= time - 0.002) continue;
        const end = this._pageEnd(stop.start, stops);
        if (!target || (end && end.start >= time - 0.002)) target = stop;
        else break;
      }
      return target;
    }

    _nextPageCached() {
      const key = `${this.songTime}|${this.visibleWindowSec}|${Boolean(this.practicePage)}|${this.dataset?.measures?.length}`;
      if (this._nextPageKey !== key) {
        this._nextPageKey = key;
        this._nextPage = this._pageTarget(1, this.songTime);
      }
      return this._nextPage;
    }

    /** Move one screen at a time (whole bars) and keep the last few notes visible for orientation. */
    _turnPage(dir) {
      if (!this.dataset?.measures?.length) return;
      if (this.isPlaying || this.countInActive) this.pause();
      const leadIn = Math.min(0.7, this.visibleWindowSec * 0.35);
      const target = this._pageTarget(dir, this.songTime);
      if (!target) return;

      const now = performance.now();
      const from = this._pageDisplayTime(now);
      // A forward swipe just after pausing keeps the context already on screen.
      const earliestView = dir > 0 && !this.practicePage ? from : 0;
      const viewStart = Math.max(earliestView, target.start - leadIn);
      const end = this._pageEnd(target.start);
      const pageWindow = end ? end.start - viewStart : this.visibleWindowSec;
      const reduceMotion = global.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const duration = reduceMotion || Math.abs(viewStart - from) < 0.002 ? 0 : 380;
      this.seekTo(target.start, { ...target, from, viewStart, window: pageWindow, startedAt: now, duration });
    }

    /** Drag on the falling notes: sideways = seek, up/down = speed (also while long-pressing). */
    _moveNoteGesture(g, e) {
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (g.mode === "hold" && Math.abs(dy) > 18) {
        // Long press, then drag up/down: set the speed (it stays after you let go)
        g.mode = "holdSpeed"; g.y = e.clientY; g.dragBase = this.speed;   // start from the 2x speed
        return;
      }
      if (g.mode === "scroll") return;   // the browser scrolls the score
      if (!g.mode) {
        if (Math.hypot(dx, dy) < 14) return;
        clearTimeout(g.holdTimer);
        g.mode = Math.abs(dx) > Math.abs(dy) ? "seek" : (g.scroll ? "scroll" : "speed");
        this._tapSkip = null;
        if (g.mode === "seek" && this.isPlaying) this.pause();
      }
      if (g.mode === "seek") {
        // Full screen width = 30 seconds of song
        const t = Math.max(0, Math.min(this.totalDurationSec, g.startTime + (dx / g.width) * 30));
        this.seekTo(t);
        const d = t - g.startTime;
        this._gestureHud(`${d >= 0 ? "⏩ +" : "⏪ −"}${Math.abs(d).toFixed(1)}s · ${this._fmtTime(t)}`);
      } else if (g.mode === "speed" || g.mode === "holdSpeed") {
        // Drag up = faster; half the screen height = ±100%, in 5% steps
        const base = g.mode === "holdSpeed" ? g.dragBase : g.startSpeed;
        const pct = Math.round((base - (dy / g.height) * 2) * 20) / 20;
        this.setSpeed(Math.max(0.25, Math.min(3, pct)));
        this._gestureHud(`Speed ${Math.round(this.speed * 100)}%`);
      }
    }

    togglePlay() {
      const willPlay = !(this.isPlaying || this.countInActive);
      if (willPlay) this.play(); else this.pause();
      this._gestureHud(willPlay ? "▶" : "❚❚");
    }

    /** Tap on the falling notes. Middle third: play / pause at once.
        Left / right third: one tap = play / pause, a quick second tap = skip back / forward 2 s (keep tapping to skip more). */
    _handleTapSkip(side) {
      if (this._tapClosedPanel) return;
      if (side === 0) { clearTimeout(this._singleTapTimer); this.togglePlay(); return; }
      const SKIP_SEC = 2;          // song seconds per tap
      const now = performance.now();
      const t = this._tapSkip || (this._tapSkip = { side: 0, time: 0, total: 0, active: false });
      const sameRun = t.side === side && now - t.time < (t.active ? 700 : 300);
      if (!sameRun) { t.active = false; t.total = 0; }
      clearTimeout(this._singleTapTimer);
      if (!sameRun) this._singleTapTimer = setTimeout(() => this.togglePlay(), 300);
      if (sameRun) {
        t.active = true;
        t.total += SKIP_SEC;
        const cur = this.isPlaying ? this._computeCurrentSongTime() : this.songTime;
        this.seekTo(cur + side * SKIP_SEC);
        let el = document.getElementById("tap-skip");
        if (!el) { el = document.createElement("div"); el.id = "tap-skip"; document.body.appendChild(el); }
        el.textContent = (side < 0 ? "⏪ " : "⏩ ") + t.total + "s";
        el.className = "show " + (side < 0 ? "left" : "right");
        clearTimeout(this._tapSkipTimer);
        this._tapSkipTimer = setTimeout(() => el.classList.remove("show"), 700);
      }
      t.side = side; t.time = now;
    }

    /** Hidden menu: swipe in from the left or right edge, or tap the small handle on the right.
        Swipe it back out, tap outside it, or press ✕ to close. */
    _bindEdgeSwipe() {
      const EDGE = 32;
      const panel = document.getElementById("side-panel");
      const handle = document.getElementById("edge-handle");
      let sw = null;
      document.addEventListener("pointerdown", (e) => {
        this._tapClosedPanel = false;
        const w = global.innerWidth;
        if (this.controlsVisible) {
          if (!panel.contains(e.target)) {
            // A tap outside the open menu only closes it
            this.closePanel();
            this._tapClosedPanel = true;
            e.stopPropagation();
          } else {
            sw = { id: e.pointerId, x: e.clientX, y: e.clientY, closing: true, side: this.panelSide };
          }
          return;
        }
        if (e.target.closest(".modal-backdrop")) return;
        // Piano keys at the bottom keep their own taps (so the lowest and highest keys still play)
        if (e.target === this.canvas && e.clientY - this.canvas.getBoundingClientRect().top >= this.renderer.strikeY) return;
        const side = e.clientX >= w - EDGE || e.target === handle ? "right" : e.clientX <= EDGE ? "left" : null;
        if (!side) return;
        sw = { id: e.pointerId, x: e.clientX, y: e.clientY, side, onHandle: e.target === handle };
        e.stopPropagation();   // the notes underneath do not get this touch
      }, true);
      document.addEventListener("pointermove", (e) => {
        if (!sw || e.pointerId !== sw.id) return;
        const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
        if (sw.closing) {
          // Drag the open menu back toward its edge to close it
          const out = sw.side === "right" ? dx : -dx;
          if (out > 50 && out > Math.abs(dy)) { this.closePanel(); sw = null; }
          return;
        }
        const inward = sw.side === "right" ? -dx : dx;
        if (inward > 24 && inward > Math.abs(dy)) { this.openPanel(sw.side); sw = null; }
      }, true);
      document.addEventListener("pointerup", (e) => {
        if (!sw || e.pointerId !== sw.id) return;
        const tap = !sw.closing && Math.hypot(e.clientX - sw.x, e.clientY - sw.y) < 10;
        if (tap && sw.onHandle) this.openPanel("right");
        else if (tap) this._handleTapSkip(sw.side === "right" ? 1 : -1);   // same tap rules as the rest of that third
        sw = null;
      }, true);
      document.addEventListener("pointercancel", () => { sw = null; }, true);
    }

    _bindGlobalEvents() {
      global.addEventListener("resize", () => this.renderer.resize());
      this._bindEdgeSwipe();
      global.addEventListener("orientationchange", () => setTimeout(() => this.renderer.resize(), 120));

      // Handle iPad Safari app-switch interruption cleanly
      document.addEventListener("visibilitychange", () => {
        if (document.hidden && (this.isPlaying || this.countInActive)) {
          this.pause();
        }
      });

      // Mac keyboard shortcuts
      global.addEventListener("keydown", (e) => {
        if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
        if (e.code === "Space") {
          e.preventDefault();
          if (this.isPlaying || this.countInActive) this.pause();
          else this.play();
        } else if (e.code === "ArrowRight") {
          e.preventDefault();
          this.stepEvent(1);
        } else if (e.code === "ArrowLeft") {
          e.preventDefault();
          this.stepEvent(-1);
        } else if (e.key === "h" || e.key === "H" || e.key === "m" || e.key === "M") {
          if (this.controlsVisible) this.closePanel(); else this.openPanel("right");
        } else if (e.key === "s" || e.key === "S") {
          this.setStepMode(!this.stepMode);
        } else if (e.key === "r" || e.key === "R") {
          this.restartPhrase();
        }
      });
    }

    async _handleFileImport(file) {
      try {
        const lower = file.name.toLowerCase();
        if (lower.endsWith(".json")) {
          const text = await file.text();
          const ds = JSON.parse(text);
          if (!ds.notes || !Array.isArray(ds.notes) || !ds.notes.length) {
            throw new Error("JSON file does not contain a valid piano dataset.");
          }
          this.currentSongId = null;
          this.loadDataset(ds);
          this._toast(`Loaded dataset: ${ds.title} (${ds.notes.length} notes)`);
        } else if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
          const buf = await file.arrayBuffer();
          const ds = MidiParser.parseMidiArrayBuffer(buf, file.name);
          this.currentSongId = null;
          this.loadDataset(ds);
          this._toast(`Imported MIDI: ${ds.title} (${ds.notes.length} notes, auto-fingered)`);
        } else {
          throw new Error("Please select a .mid/.midi or .json dataset file (for .mxl/.xml, run python3 python/import_song.py).");
        }
      } catch (err) {
        this._toast(`Import error: ${err.message}`);
      }
    }

    _openSourceModal() {
      const ds = this.dataset;
      if (!ds) return;
      const src = ds.source || {};
      const body = document.getElementById("source-modal-body");
      const editedCount = ds.notes.filter(n => n.fingering_status === "user_edited").length;
      const verifiedCount = ds.notes.filter(n => n.fingering_status === "teacher_verified").length;
      const suggCount = ds.notes.length - editedCount - verifiedCount;
      const isDemo = src.type === "original_demo";
      const sourceStatus = src.is_exact_target_song
        ? "Yes — Verified target arrangement"
        : (isDemo ? "No — Original E♭ Major Demonstration Piece" : "User-imported music file");
      body.innerHTML = `
        <p><strong>Song:</strong> ${this._escapeHtml(ds.title)}</p>
        <p><strong>Exact target song ("The Voice" by Anime Piano Tutorials)?</strong> ${sourceStatus}</p>
        <p><strong>Provenance:</strong> ${this._escapeHtml(src.provenance || "User-supplied file")}</p>
        <p><strong>Hand assignment:</strong> ${this._escapeHtml(src.hand_assignment_note || "Stored in dataset")}</p>
        <p><strong>Fingering verification status:</strong> ${suggCount} auto-suggested · ${editedCount} user-edited · ${verifiedCount} teacher-verified.</p>
        <p><strong>Audio source:</strong> ${this._escapeHtml(this.audio.soundLabel)} — pitch-preserving at all speeds (25%–300%).</p>
        <p style="font-size:12px;color:#9aa5b8;">To practise <em>The Voice (Tada Koe Hitotsu)</em> once you obtain a legitimate matching <code>.mid</code> or <code>.mxl</code> file, tap <strong>Import MIDI / JSON</strong> in Controls or run <code>python3 python/import_song.py your_file.mid --set-default</code> to update both this player and all 3 landscape PDFs.</p>
      `;
      document.getElementById("modal-source").classList.remove("hidden");
    }

    // -----------------------------------------------------------------------
    // Video-style controls, views and touch gestures
    // -----------------------------------------------------------------------

    _updateTimeline() {
      const scrub = document.getElementById("rng-seek");
      const t = Math.min(this.totalDurationSec, this.songTime);
      if (scrub && !this._scrubbing) scrub.value = t.toFixed(2);
      const pctDone = `${(t / (this.totalDurationSec || 1)) * 100}%`;
      if (scrub) scrub.style.setProperty("--pct", `${(Number(scrub.value) / (this.totalDurationSec || 1)) * 100}%`);
      const prog = this._progEl || (this._progEl = document.querySelector("#mini-progress i"));
      if (prog) prog.style.width = pctDone;
      const lbl = document.getElementById("ui-time");
      const txt = `${this._fmtTime(this.songTime)} / ${this._fmtTime(this.totalDurationSec)}`;
      if (lbl && lbl.textContent !== txt) lbl.textContent = txt;
      const m = this.dataset ? this._measureAt(this.songTime) : null;
      const bar = document.getElementById("ui-bar-no");
      const btxt = m ? `Bar ${m.measure}` : "";
      if (bar && bar.textContent !== btxt) bar.textContent = btxt;
    }

    _setHandPreviewRequested(enabled) {
      this.handPreviewRequested = enabled;
      if (!enabled) this.handPreviewFailed = false;
      try { localStorage.setItem("piano3dHands", enabled ? "on" : "off"); } catch (_) {}
      if (enabled && this.viewMode === "sheet") this.setView("split");
      else this._syncHandPreview();
    }

    _showHandPreviewFailure() {
      this.handPreview?.dispose();
      this.handPreview = null;
      this.handPreviewFailed = true;
      this._syncHandPreview();
    }

    _syncHandPreview() {
      const panel = document.getElementById("hand-preview");
      const status = document.getElementById("hand-preview-status");
      const enabled = this.handPreviewRequested && this.viewMode !== "sheet";
      panel.hidden = !enabled;
      document.getElementById("chk-show-3d-hands").checked = this.handPreviewRequested;
      document.getElementById("btn-3d-hands").setAttribute("aria-pressed", String(enabled));
      this.renderer.handPreviewVisible = enabled;
      requestAnimationFrame(() => this.renderer.resize());
      if (!enabled) {
        this.handPreview?.suspend();
        return;
      }
      if (this.handPreviewFailed) {
        panel.dataset.state = "unavailable";
        status.textContent = "3D hands are unavailable on this device. Use the finger numbers on the keyboard.";
        panel.querySelector("#hand-preview-angle").hidden = true;
        panel.querySelector("#hand-preview-credit").hidden = true;
        panel.querySelector("#hand-preview-labels").replaceChildren();
        return;
      }
      if (this.handPreview) {
        this.handPreview.resume();
        return;
      }
      panel.dataset.state = "loading";
      status.textContent = "Loading 3D hands…";
      if (this.handPreviewLoading) return;
      this.handPreviewLoading = import(new URL("js/hand-view.bundle.js", document.baseURI).href)
        .then(({ HandView }) => HandView.create(panel, () => this._showHandPreviewFailure()))
        .then(preview => {
          this.handPreview = preview;
          this._syncHandPreview();
        })
        .catch(() => this._showHandPreviewFailure())
        .finally(() => { this.handPreviewLoading = null; });
    }

    setView(view) {
      if (!["notes", "split", "sheet"].includes(view)) view = "notes";
      this.viewMode = view;
      document.body.dataset.view = view;
      this._syncHandPreview();
      try { localStorage.setItem("pianoView", view); } catch (_) {}
      document.querySelectorAll(".view-seg button").forEach(b => b.classList.toggle("on", b.dataset.view === view));
      requestAnimationFrame(() => {
        this.renderer.resize();
        if (this.sheet) this.sheet.ensureRendered();
      });
    }

    openPanel(side = "right") {
      const panel = document.getElementById("side-panel");
      this.panelSide = side;
      panel.classList.toggle("left", side === "left");
      this.controlsVisible = true;
      panel.setAttribute("aria-hidden", "false");
      void panel.offsetWidth;   // apply the side class first, so it slides in from that side
      document.body.classList.add("panel-open");
    }

    closePanel() {
      this.controlsVisible = false;
      document.body.classList.remove("panel-open");
      document.getElementById("side-panel").setAttribute("aria-hidden", "true");
    }

    // Older names, still used by a few callers
    showControls() {}
    hideControls() { this.closePanel(); }

    _gestureHud(text) {
      const el = document.getElementById("gesture-hud");
      el.textContent = text;
      el.classList.add("show");
      clearTimeout(this._gestureHudTimer);
      this._gestureHudTimer = setTimeout(() => el.classList.remove("show"), 650);
    }

    _syncUI() {
      const $ = (id) => document.getElementById(id);


      // Edit banner
      $("edit-hud").classList.toggle("hidden", !this.editMode);

      // Play button
      const playBtn = $("btn-play");
      const playing = this.isPlaying || this.countInActive;
      if (playBtn.dataset.state !== String(playing)) {
        playBtn.dataset.state = String(playing);
        playBtn.innerHTML = playing
          ? '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>'
          : '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.9l10.2-6.5a1 1 0 0 0 0-1.7L9.5 4.6A1 1 0 0 0 8 5.5z"/></svg>';
      }
      document.body.classList.toggle("playing", playing);

      // Speed
      const pct = Math.round(this.speed * 100);
      $("rng-speed").value = pct;
      $("val-speed").textContent = `${pct}%`;
      const speedCycle = $("btn-speed-cycle");
      if (speedCycle) speedCycle.textContent = `${pct}%`;
      document.querySelectorAll(".btn-speed-preset").forEach(b => {
        b.classList.toggle("btn-active", Number(b.dataset.speed) === pct);
      });

      // Hands mode buttons
      $("btn-mode-both").classList.toggle("btn-active", this.showLeft && this.showRight);
      $("btn-mode-rh").classList.toggle("btn-active", !this.showLeft && this.showRight);
      $("btn-mode-lh").classList.toggle("btn-active-lh", this.showLeft && !this.showRight);
      $("chk-vis-lh").checked = this.showLeft;
      $("chk-vis-rh").checked = this.showRight;
      $("chk-snd-lh").checked = this.soundLeft;
      $("chk-snd-rh").checked = this.soundRight;

      // Mode toggles
      $("btn-step-mode").classList.toggle("btn-active", this.stepMode);
      $("btn-metro").classList.toggle("btn-active", this.metronomeEnabled);
      $("btn-countin").classList.toggle("btn-active", this.countInEnabled);
      $("btn-edit-fingers").classList.toggle("btn-active-warn", this.editMode);

      // Loop status
      const lStatus = $("ui-loop-status");
      if (this.loopEnabled && this.loopA !== null && this.loopB !== null) {
        lStatus.textContent = `Loop: ${this._fmtTime(this.loopA)}–${this._fmtTime(this.loopB)}`;
      } else if (this.loopA !== null) {
        lStatus.textContent = `A: ${this._fmtTime(this.loopA)} (set B)`;
      } else {
        lStatus.textContent = "Loop: Off";
      }

      // Time & scrubber
      this._updateTimeline();

      // Sync phrase & measure dropdowns quietly
      if (this.dataset) {
        const p = this._getCurrentPhrase();
        if (p) $("sel-phrase").value = p.id;
        const measure = this._measureAt(this.songTime);
        this._showSongKey(this._keyAtMeasure(measure));
        if (measure) $("sel-measure").value = String(measure.measure);
      }

    }

    _toast(msg) {
      const el = document.getElementById("toast");
      el.textContent = msg;
      el.classList.add("show");
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
    }

    _fmtTime(sec) {
      const s = Math.max(0, Math.floor(sec));
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${m}:${String(r).padStart(2, "0")}`;
    }

    _escapeHtml(str) {
      return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    global.pianoApp = new PianoTeacherApp();
  });
})(typeof window !== "undefined" ? window : globalThis);
