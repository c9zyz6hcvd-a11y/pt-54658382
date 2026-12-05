/* sheet_view.js — Draws the song's sheet music from its MusicXML (the same file the falling notes come from)
   and moves a coloured column over the notes being played, like a piano-tutorial video. */
(function (global) {
  "use strict";

  const UNIT_PX = 10; // OSMD: 1 layout unit = 10 px at zoom 1

  class SheetView {
    constructor(app) {
      this.app = app;
      this.pane = document.getElementById("sheet-pane");
      this.host = document.getElementById("sheet-osmd");
      this.cursor = document.getElementById("sheet-cursor");
      this.msg = document.getElementById("sheet-msg");
      this.osmd = null;
      this.songId = null;      // song whose MusicXML is loaded
      this.renderedFor = null; // "songId|width" of the last layout
      this.index = [];         // per measure: { top, bottom, left, right, dur, entries: [{t, x}] }
      this.lastKey = "";
      this._loading = null;
      global.addEventListener("resize", () => {
        clearTimeout(this._rt);
        this._rt = setTimeout(() => this.ensureRendered(), 250);
      });
    }

    get visible() { return document.body.dataset.view !== "notes"; }

    /** Called when the app switches song. Loads the score only when it will be shown. */
    setSong(songId) {
      if (songId === this.songId) return;
      this.songId = songId;
      this.renderedFor = null;
      this._lineTop = undefined;
      this.index = [];
      this.host.innerHTML = "";
      this.cursor.style.display = "none";
      if (this.visible) this.ensureRendered();
    }

    async ensureRendered() {
      if (!this.visible) return;
      const id = this.songId;
      if (!id) { this._showMsg("No score for this song (imported file)."); return; }
      const width = Math.round(this.pane.clientWidth);
      const key = `${id}|${width}`;
      if (this.renderedFor === key || this._loading === key) return;
      this._loading = key;
      this._showMsg("Drawing score…");
      try {
        if (!global.opensheetmusicdisplay) throw new Error("score library missing");
        if (!this.osmd || this.osmd._songId !== id) {
          const res = await fetch(`songs/${id}.musicxml`, { cache: "no-store" });
          if (!res.ok) throw new Error(`no score file (HTTP ${res.status})`);
          const xml = await res.text();
          if (this.songId !== id) return;
          this.host.innerHTML = "";
          this.osmd = new global.opensheetmusicdisplay.OpenSheetMusicDisplay(this.host, {
            backend: "svg", autoResize: false, drawTitle: false, drawSubtitle: false,
            drawComposer: false, drawLyricist: false, drawCredits: false, drawPartNames: false,
            drawingParameters: "compact", disableCursor: true,
          });
          await this.osmd.load(xml);
          this.osmd._songId = id;
        }
        if (this.songId !== id) return;
        // Fit about 4 bars per line on an iPad-width screen.
        this.osmd.zoom = Math.max(0.55, Math.min(1.0, width / 1500));
        this.osmd.render();
        this._buildIndex();
        this._lineTop = undefined;
        this._maxLineH = Math.max(0, ...this.index.filter(Boolean).map(r => r.bottom - r.top));
        this.renderedFor = key;
        this._showMsg("");
        this.lastKey = "";
        this.update(this.app.songTime, true);
      } catch (err) {
        this._showMsg(`Score not available: ${err.message}`);
      } finally {
        if (this._loading === key) this._loading = null;
      }
    }

    _showMsg(text) {
      this.msg.textContent = text;
      this.msg.style.display = text ? "block" : "none";
    }

    _buildIndex() {
      const px = UNIT_PX * this.osmd.zoom;
      // OSMD positions are inside the SVG; the cursor lives in the pane, so add where the SVG sits in the pane
      const svg = this.host.querySelector("svg");
      const pr = this.pane.getBoundingClientRect();
      const sr = (svg || this.host).getBoundingClientRect();
      const ox = sr.left - pr.left + this.pane.scrollLeft, oy = sr.top - pr.top + this.pane.scrollTop;
      const list = this.osmd.GraphicSheet.MeasureList;
      this.index = list.map(row => {
        const staffs = (row || []).filter(Boolean);
        if (!staffs.length) return null;
        const first = staffs[0], last = staffs[staffs.length - 1];
        const ps = first.PositionAndShape;
        const byTime = new Map();
        for (const gm of staffs) {
          for (const se of gm.staffEntries || []) {
            const t = se.relInMeasureTimestamp.RealValue;
            const x = se.PositionAndShape.AbsolutePosition.x;
            const k = t.toFixed(5);
            if (!byTime.has(k) || x < byTime.get(k).x) byTime.set(k, { t, x });
          }
        }
        const entries = [...byTime.values()].sort((a, b) => a.t - b.t)
          .map(e => ({ t: e.t, x: e.x * px + ox }));
        return {
          left: ps.AbsolutePosition.x * px + ox,
          right: (ps.AbsolutePosition.x + ps.Size.width) * px + ox,
          top: (first.PositionAndShape.AbsolutePosition.y - 1.5) * px + oy,
          bottom: (last.PositionAndShape.AbsolutePosition.y + 5.5) * px + oy,
          dur: first.parentSourceMeasure.Duration.RealValue || 1,
          entries,
        };
      });
    }

    /** Index into dataset.measures for a song time. */
    _measureIdx(time) {
      const ms = this.app.dataset?.measures || [];
      let lo = 0, hi = ms.length - 1, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (ms[mid].start_sec <= time + 1e-6) { ans = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return ans;
    }

    /** Move the coloured column to the notes playing at `time` (song seconds). */
    update(time, force = false) {
      if (!this.visible || !this.index.length) return;
      const ms = this.app.dataset?.measures || [];
      const i = this._measureIdx(time);
      const m = this.index[i], dm = ms[i];
      if (!m || !dm) { this.cursor.style.display = "none"; return; }
      const span = Math.max(1e-6, dm.end_sec - dm.start_sec);
      const tWhole = Math.max(0, Math.min(m.dur, ((time - dm.start_sec) / span) * m.dur));
      // Glide smoothly from one note column to the next, in time with the music
      const es = m.entries;
      let k = -1;
      for (let j = 0; j < es.length; j++) { if (es[j].t <= tWhole + 1e-4) k = j; else break; }
      const nextRow = this.index[i + 1];
      const endX = (nextRow && nextRow.top === m.top && nextRow.entries.length) ? nextRow.entries[0].x : m.right - 4;
      let x;
      if (!es.length) x = m.left + (m.right - m.left) * (tWhole / m.dur);
      else if (k < 0) x = es[0].x;   // before the first note of the bar
      else {
        const a = es[k], b = es[k + 1] || { t: m.dur, x: endX };
        const f = b.t > a.t ? (tWhole - a.t) / (b.t - a.t) : 0;
        x = a.x + (b.x - a.x) * Math.max(0, Math.min(1, f));
      }
      x = Math.round(x * 2) / 2;
      const key = `${i}|${x}`;
      if (key === this.lastKey && !force) return;
      if (force) this._seeked = true;
      this.lastKey = key;
      const w = 2.6 * UNIT_PX * this.osmd.zoom;
      const c = this.cursor;
      c.style.display = "block";
      c.style.transform = `translate(${x - w * 0.5}px, ${m.top}px)`;
      c.style.width = `${w}px`;
      c.style.height = `${m.bottom - m.top}px`;
      this._follow(m);
    }

    /** Keep the current line in view. When a line ends, glide up by one line only,
        so the line just played stays visible above (no jump of the whole page). */
    _follow(m) {
      const p = this.pane;
      if (this._lineTop === m.top && !this._seeked) return;
      const prevTop = this._lineTop;
      this._lineTop = m.top;
      const h = p.clientHeight;
      const lineH = m.bottom - m.top;
      // Room for one line above the current one, if the pane is tall enough
      // Small pane (Score + Notes): current line always at the top.
      // Tall pane (Score): keep the line just played visible above it.
      let above = 6;
      const roomy = h > (this._maxLineH || lineH) * 2.2;
      if (roomy && prevTop !== undefined && prevTop < m.top) above = Math.min(m.top - prevTop, h - lineH - 12);
      else if (roomy) above = Math.min(lineH * 0.9, h - lineH - 12);
      const target = Math.max(0, m.top - above);
      const nextLine = prevTop !== undefined && m.top > prevTop && m.top - prevTop < lineH * 2.5;
      const smooth = nextLine && this.app.isPlaying;
      this._seeked = false;
      if (Math.abs(target - p.scrollTop) > 2) p.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
    }

    /** Song time of the note column nearest a tap on the score, or null. */
    _timeAt(clientX, clientY) {
      const r = this.pane.getBoundingClientRect();
      const x = clientX - r.left + this.pane.scrollLeft, y = clientY - r.top + this.pane.scrollTop;
      const ms = this.app.dataset?.measures || [];
      let best = null, bestD = Infinity;
      this.index.forEach((m, i) => {
        if (!m || !ms[i] || y < m.top - 10 || y > m.bottom + 10) return;
        for (const e of m.entries) {
          const d = Math.abs(e.x - x);
          if (d < bestD) { bestD = d; best = { m, i, e }; }
        }
      });
      if (!best || bestD > 80) return null;
      const dm = ms[best.i];
      return dm.start_sec + (best.e.t / best.m.dur) * (dm.end_sec - dm.start_sec);
    }
  }

  global.SheetView = SheetView;
})(window);
