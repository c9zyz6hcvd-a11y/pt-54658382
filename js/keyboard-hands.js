(() => {
  // ../../../../../piano_teacher/hand3d/timeline.mjs
  var EPSILON = 2e-6;
  var SIDES = ["left", "right"];
  function validNote(note) {
    return Number.isInteger(note.midi) && note.midi >= 21 && note.midi <= 108 && Number.isFinite(note.start_sec) && Number.isFinite(note.duration_sec) && note.duration_sec > 0;
  }
  function makeTimeline(notes) {
    const changes = [];
    for (const note of notes) {
      if (!validNote(note)) continue;
      const attack = note.start_sec + (Number(note.attack_delay_sec) || 0);
      const release = note.start_sec + note.duration_sec;
      if (attack >= release) continue;
      changes.push({ time: attack, note, down: true }, { time: release, note, down: false });
    }
    changes.sort((a, b) => a.time - b.time || Number(a.down) - Number(b.down));
    const active = /* @__PURE__ */ new Set();
    const frames = [];
    for (let i = 0; i < changes.length; ) {
      const time = changes[i].time;
      while (i < changes.length && changes[i].time - time <= EPSILON) {
        const change = changes[i++];
        if (change.down) active.add(change.note);
        else active.delete(change.note);
      }
      frames.push({ time, notes: [...active].sort((a, b) => a.midi - b.midi) });
    }
    return frames;
  }
  function buildTimeline(notes) {
    return Object.fromEntries(SIDES.map((side) => [
      side,
      makeTimeline(notes.filter((note) => note.hand === side))
    ]));
  }
  function atOrBefore(frames, time) {
    let low = 0;
    let high = frames.length;
    while (low < high) {
      const mid = low + high >> 1;
      if (frames[mid].time <= time + EPSILON) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  }
  function frameForHand(frames, side, time, step, speed) {
    if (step) {
      const notes = [...step.pressNotes, ...step.holdNotes].filter((note) => note.hand === side && validNote(note));
      return { notes, hovering: false };
    }
    const i = atOrBefore(frames, time);
    const current = frames[i];
    if (current?.notes.length) {
      const next2 = frames[i + 1];
      const upcoming = next2?.notes.length ? next2 : frames[i + 2];
      const lead2 = Math.max(0.08, Math.min(0.28, 0.18 * speed));
      const anticipate = upcoming?.notes.length ? Math.max(0, 1 - (upcoming.time - time) / lead2) : 0;
      return { notes: current.notes, hovering: false, upcoming: upcoming?.notes, anticipate };
    }
    const next = frames[i + 1];
    const previous = frames[i - 1];
    if (!next) {
      return { notes: previous?.notes || [], hovering: true };
    }
    const lead = Math.max(0.1, Math.min(0.5, 0.28 * speed));
    const progress = Math.max(0, Math.min(1, 1 - (next.time - time) / lead));
    if (!previous || progress > 0) {
      return { notes: next.notes, previous: previous?.notes, progress, hovering: true };
    }
    return { notes: previous.notes, hovering: true };
  }

  // ../../../../../piano_teacher/hand3d/keyboard-hands.mjs
  var restX = [-2.12, -0.92, 0.07, 1.05, 1.98];
  var restDepth = [1.15, -0.18, -0.49, -0.25, 0.3];
  var baseX = [-1.18, -0.92, 0, 0.88, 1.55];
  var baseY = [2.95, 1.86, 1.64, 1.75, 2.09];
  var radii = [0.36, 0.32, 0.34, 0.31, 0.26];
  var clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  var mix = (a, b, t) => a + (b - a) * t;
  function grip(notes, layout, sign) {
    const targets = /* @__PURE__ */ new Map();
    for (const n of notes || []) {
      const key = layout.byMidi.get(n.midi);
      const finger = Number(n.finger) - 1;
      if (key && Number.isInteger(finger) && finger >= 0 && finger < 5 && !targets.has(finger))
        targets.set(finger, key);
    }
    const anchors = [...targets].map(([f, k]) => k.center - sign * restX[f]).sort((a, b) => a - b);
    const middle = Math.floor(anchors.length / 2);
    const center = anchors.length ? (anchors[middle] + anchors[Math.floor((anchors.length - 1) / 2)]) / 2 : null;
    return { targets, center };
  }
  function drawHand(ctx, pose, sign, x, y, width, depth) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(width * sign, depth);
    const tip = pose.tips.map((p, i) => ({ x: sign * (p.x - pose.center), y: p.y, r: radii[i] }));
    const skin = ctx.createLinearGradient(-2, 0, 2.5, 3);
    skin.addColorStop(0, "#c78366");
    skin.addColorStop(0.24, "#e4a88a");
    skin.addColorStop(0.54, "#efbca1");
    skin.addColorStop(0.82, "#d99d80");
    skin.addColorStop(1, "#bc8066");
    ctx.beginPath();
    ctx.moveTo(-0.96, 6.8);
    ctx.bezierCurveTo(-0.73, 5, -0.96, 4, -1.52, 3.25);
    for (let i = 0; i < 5; i++) {
      const p = tip[i], bx = baseX[i], by = baseY[i], r = p.r;
      ctx.bezierCurveTo(bx - r, by - 0.12, p.x - r * 1.18, p.y + 0.64, p.x - r, p.y + 0.22);
      ctx.bezierCurveTo(p.x - r, p.y - 0.12, p.x + r * 0.87, p.y - 0.16, p.x + r, p.y + 0.22);
      ctx.bezierCurveTo(p.x + r * 1.12, p.y + 0.61, bx + r, by - 0.34, bx + r, by + 0.04);
      if (i < 4) {
        const nx = baseX[i + 1] - radii[i + 1];
        ctx.quadraticCurveTo((bx + r + nx) / 2, by + (i === 0 ? 0.2 : 0.37), nx, baseY[i + 1] + 0.12);
      }
    }
    ctx.bezierCurveTo(2.03, 3.55, 1.05, 4.14, 1.02, 5.11);
    ctx.lineTo(1.17, 6.8);
    ctx.closePath();
    ctx.fillStyle = skin;
    ctx.strokeStyle = "#a46e58";
    ctx.lineWidth = 0.052;
    ctx.save();
    ctx.shadowColor = "rgba(42,24,20,.32)";
    ctx.shadowBlur = width * 0.17;
    ctx.shadowOffsetY = depth * 0.1;
    ctx.fill();
    ctx.restore();
    ctx.stroke();
    ctx.save();
    ctx.clip();
    for (const [cx, cy, rad, tone] of [
      [-0.98, 3.5, 0.99, "rgba(160,89,67,.19)"],
      [0.14, 2.35, 1.58, "rgba(255,220,190,.40)"],
      [1.47, 3.68, 0.95, "rgba(160,91,73,.24)"]
    ]) {
      const wash = ctx.createRadialGradient(cx, cy, 0.04, cx, cy, rad);
      wash.addColorStop(0, tone);
      wash.addColorStop(1, "rgba(215,156,128,0)");
      ctx.fillStyle = wash;
      ctx.fillRect(cx - rad, cy - rad, 2 * rad, 2 * rad);
    }
    for (let i = 0; i < 5; i++) {
      const p = tip[i], bx = baseX[i], by = baseY[i];
      const dx = bx - p.x, dy = by - p.y, angle = -Math.atan2(dx, dy);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(angle);
      const shade = ctx.createLinearGradient(-p.r, 0, p.r, 0);
      shade.addColorStop(0, "rgba(131,70,55,.19)");
      shade.addColorStop(0.46, "rgba(255,226,203,.24)");
      shade.addColorStop(1, "rgba(153,77,61,.12)");
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.ellipse(0, dy * 0.5, p.r, Math.max(0.35, dy * 0.51), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ecc3b4";
      ctx.strokeStyle = "#ca9382";
      ctx.lineWidth = 0.025;
      ctx.beginPath();
      ctx.ellipse(0, 0.25, p.r * 0.62, 0.228, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = "rgba(156,92,73,.38)";
      for (const d of [0.52, 0.59]) {
        const at = Math.hypot(dx, dy) * d;
        ctx.beginPath();
        ctx.moveTo(-p.r * 0.51, at);
        ctx.quadraticCurveTo(0, at - 0.08, p.r * 0.55, at + 0.014);
        ctx.stroke();
      }
      ctx.restore();
      if (i > 0) {
        ctx.strokeStyle = "rgba(255,230,205,.18)";
        ctx.lineWidth = 0.046;
        ctx.beginPath();
        ctx.moveTo(bx, by + 0.22);
        ctx.quadraticCurveTo(bx * 0.88, 3.05, bx * 0.43, 4.4);
        ctx.stroke();
      }
    }
    ctx.restore();
    ctx.restore();
  }
  var KeyboardHands = class {
    constructor() {
      this.poses = {};
      this.lastNow = 0;
    }
    draw(renderer, dataset, revision, time, step, speed, now, left, right) {
      if (dataset !== this.dataset || revision !== this.revision) {
        this.timeline = buildTimeline(dataset.notes);
        this.dataset = dataset;
        this.revision = revision;
      }
      const dt = this.lastNow ? clamp((now - this.lastNow) / 1e3, 0, 0.06) : 0.016;
      this.lastNow = now;
      const alpha = 1 - Math.exp(-dt / 0.056);
      const { ctx, layout, kbHeight, strikeY } = renderer;
      const { unitW, offsetX } = renderer.getKeyMetrics();
      const depth = Math.min(unitW, kbHeight * 0.154);
      ctx.save();
      ctx.scale(renderer.dpr, renderer.dpr);
      try {
        for (const side of SIDES) {
          const sign = side === "left" ? -1 : 1;
          const frame = frameForHand(this.timeline[side], side, time, step, speed);
          const muted = side === "left" ? !left : !right;
          const current = grip(muted ? [] : frame.notes, layout, sign);
          const next = grip(muted ? [] : frame.upcoming, layout, sign);
          const previous = grip(frame.previous, layout, sign);
          const visibleMin = -offsetX / unitW, visibleMax = visibleMin + renderer.width / unitW;
          const home = layout.byMidi.get(side === "left" ? 48 : 67)?.center ?? layout.whiteCount * 0.5;
          let center = current.center ?? this.poses[side]?.center ?? home;
          if (frame.hovering && previous.center != null && current.center != null)
            center = mix(previous.center, current.center, frame.progress ?? 1);
          else if (current.center != null && next.center != null)
            center += clamp(next.center - center, -0.36, 0.36) * (frame.anticipate || 0);
          center = clamp(center, visibleMin + 1.9, visibleMax - 1.9);
          const goals = restX.map((rx, i) => {
            const hit = current.targets.get(i), soon = next.targets.get(i);
            let x = center + rx * sign, y = restDepth[i];
            if (hit) {
              x = hit.center;
              if (frame.hovering && previous.center != null)
                x = mix(previous.targets.get(i)?.center ?? previous.center + rx * sign, x, frame.progress ?? 1);
              y = (hit.isBlack ? -1.04 : 0.22) + (i === 0 ? 0.52 : 0) + (frame.hovering ? -0.22 : 0.08);
            } else if (soon) x = mix(x, soon.center, frame.anticipate || 0);
            x = center + sign * clamp(sign * (x - center), rx - 1.55, rx + 1.55);
            return { x, y };
          });
          for (let i = 3; i >= 1; i--) {
            if (!current.targets.has(i) && sign * (goals[i + 1].x - goals[i].x) < 0.48)
              goals[i].x = goals[i + 1].x - 0.48 * sign;
          }
          for (let i = 2; i < 5; i++) {
            if (!current.targets.has(i) && sign * (goals[i].x - goals[i - 1].x) < 0.48)
              goals[i].x = goals[i - 1].x + 0.48 * sign;
          }
          const pose = this.poses[side] ??= { center, tips: goals.map((p) => ({ ...p })) };
          pose.center = mix(pose.center, center, alpha);
          goals.forEach((p, i) => {
            pose.tips[i].x = mix(pose.tips[i].x, p.x, alpha);
            pose.tips[i].y = mix(pose.tips[i].y, p.y, alpha);
          });
          drawHand(ctx, pose, sign, offsetX + pose.center * unitW, strikeY + kbHeight * window.PianoGeom.BLACK_KEY_HEIGHT_RATIO, unitW, depth);
        }
      } finally {
        ctx.restore();
      }
    }
  };
  window.KeyboardHands = KeyboardHands;
})();
