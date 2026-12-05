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
      title.textContent = `Hand Move: ${sh.label} (${note.hand === "left" ? "Left" : "Right"} Hand, m.${note.measure})`;
      body.innerHTML = `
        <p style="margin:0 0 10px 0;font-size:13.5px;color:#ffe999;"><strong>${sh.reason}</strong></p>
        ${renderShiftHandSnapshot(sh.before_hand, "BEFORE (Previous comfortable hand position)", null, null, preferFlats)}
        ${renderShiftHandSnapshot(sh.after_hand, `AFTER (New position — land Finger ${sh.dest_finger} on ${sh.dest_pitch})`, sh.dest_midi, sh.dest_finger, preferFlats)}
        <p style="margin:6px 0 0 0;font-size:12px;color:#9aa5b8;">Tip: Lift the whole hand smoothly without stretching your fingers apart. Let finger ${sh.dest_finger} guide the hand onto ${sh.dest_pitch}.</p>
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
