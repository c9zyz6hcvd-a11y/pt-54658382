/**
 * fingering_editor.js — Non-destructive fingering/hand editor & Before/After hand-shift diagram modal.
 */
(function (global) {
  "use strict";

  const Geom = global.PianoGeom;

  function renderShiftHandSnapshot(snapshot, title, accentMidi, accentFinger, preferFlats = true) {
    if (!snapshot || !snapshot.fingers) return "";
    const midis = Object.values(snapshot.fingers).map(v => v.midi);
    const minM = Math.max(21, Math.min(...midis, accentMidi || 60) - 3);
    const maxM = Math.min(108, Math.max(...midis, accentMidi || 60) + 3);
    // Align boundaries to white keys for a clean SVG snippet
    let startM = minM;
    while (startM > 21 && Geom.isBlackKey(startM)) startM--;
    let endM = maxM;
    while (endM < 108 && Geom.isBlackKey(endM)) endM++;

    const isLH = snapshot.hand === "left";
    const fillCol = isLH ? "#5aa3f5" : "#78d65c";
    const badgeCol = isLH ? "#154682" : "#1b5412";
    const highlight = {};
    for (const [f, info] of Object.entries(snapshot.fingers)) {
      const isTarget = accentMidi && info.midi === accentMidi;
      highlight[info.midi] = {
        fill: isTarget ? "#f4c430" : fillCol,
        badge: f,
        badgeFill: isTarget ? "#8a5a00" : badgeCol,
      };
    }
    if (accentMidi && !highlight[accentMidi]) {
      highlight[accentMidi] = { fill: "#f4c430", badge: String(accentFinger || ""), badgeFill: "#8a5a00" };
    }
    return `
      <div style="margin-bottom:8px;">
        <div style="font-size:12px;font-weight:700;color:#cfd8e8;margin-bottom:4px;">${title}</div>
        ${global.renderMiniSvgKeyboard(startM, endM, { width: 580, height: 132, highlight, preferFlats })}
      </div>`;
  }

  class ShiftDiagramModal {
    constructor(modalEl) {
      this.modalEl = modalEl;
    }

    show(note, preferFlats = true) {
      if (!note || !note.hand_shift) return;
      const sh = note.hand_shift;
      const body = this.modalEl.querySelector("#shift-modal-body");
      const title = this.modalEl.querySelector("#shift-modal-title");
      const handWord = note.hand === "left" ? "left" : "right";
      const fNames = { 1: "thumb", 2: "index", 3: "middle", 4: "ring", 5: "little" };
      title.textContent = `Bar ${note.measure}: move your ${handWord} hand`;
      const line = `Move your ${handWord} hand ${sh.direction === "right" ? "up" : "down"}. ` +
        `Put finger ${sh.dest_finger} (${fNames[sh.dest_finger] || ""}) on ${sh.dest_pitch}.`;
      const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      body.innerHTML = `
        <p style="margin:0 0 10px 0;font-size:15px;color:#ffe999;"><strong>${esc(line)}</strong></p>
        ${renderShiftHandSnapshot(sh.after_hand, `New hand place: finger ${sh.dest_finger} lands on the gold key (${esc(sh.dest_pitch)})`, sh.dest_midi, sh.dest_finger, preferFlats)}
      `;
      this.modalEl.classList.remove("hidden");
    }

    close() {
      this.modalEl.classList.add("hidden");
    }
  }

  class NoteFingeringEditor {
    constructor(modalEl, onSave, onClose) {
      this.modalEl = modalEl;
      this.onSave = onSave;
      this.onClose = onClose;
      this.currentNote = null;
      this._bind();
    }

    _bind() {
      this.modalEl.querySelector("#fe-close").addEventListener("click", () => this.close());
      this.modalEl.querySelector("#fe-save").addEventListener("click", () => {
        if (!this.currentNote) return;
        const hand = this.modalEl.querySelector("#fe-hand").value;
        const finger = Number(this.modalEl.querySelector("#fe-finger").value);
        const status = this.modalEl.querySelector("#fe-status").value;
        const clearShift = this.modalEl.querySelector("#fe-clear-shift").checked;

        this.currentNote.hand = hand;
        this.currentNote.finger = finger;
        this.currentNote.fingering_status = status;
        this.currentNote.hand_shift_suppressed = Boolean(clearShift);
        if (clearShift) this.currentNote.hand_shift = null;

        const saved = this.currentNote;
        this.close();
        if (this.onSave) this.onSave(saved);
      });
    }

    open(note) {
      this.currentNote = note;
      this.modalEl.querySelector("#fe-title").textContent =
        `Edit Fingering — ${note.pitch} (m.${note.measure}, beat ${note.start_beat})`;
      this.modalEl.querySelector("#fe-meta").textContent =
        `Note ID: ${note.id} · Pitch & timing stay untouched (non-destructive edit).`;
      this.modalEl.querySelector("#fe-hand").value = note.hand;
      this.modalEl.querySelector("#fe-finger").value = String(note.finger);
      this.modalEl.querySelector("#fe-status").value =
        note.fingering_status === "teacher_verified" ? "teacher_verified" : "user_edited";
      this.modalEl.querySelector("#fe-clear-shift").checked = Boolean(note.hand_shift_suppressed);
      this.modalEl.classList.remove("hidden");
    }

    close() {
      this.modalEl.classList.add("hidden");
      this.currentNote = null;
      if (this.onClose) this.onClose();
    }
  }

  global.ShiftDiagramModal = ShiftDiagramModal;
  global.NoteFingeringEditor = NoteFingeringEditor;
})(typeof window !== "undefined" ? window : globalThis);
