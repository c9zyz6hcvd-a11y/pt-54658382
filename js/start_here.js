/**
 * start_here.js — Separate, concise "Start Here" beginner foundation guide.
 * Includes accurate vector keyboard SVG diagrams and short original interactive exercises.
 */
(function (global) {
  "use strict";

  const Geom = global.PianoGeom;

  function renderSvgKeyboard(startMidi, endMidi, opts = {}) {
    const layout = Geom.buildKeyboardLayout(startMidi, endMidi);
    const W = opts.width || 680;
    const H = opts.height || 135;
    const unitW = W / layout.totalUnits;
    const blackH = H * Geom.BLACK_KEY_HEIGHT_RATIO;
    const highlight = opts.highlight || {}; // midi -> { fill, label, badge }
    const showLabels = opts.showLabels !== false;
    const preferFlats = opts.preferFlats !== false;
    const interactive = Boolean(opts.interactive);

    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;border-radius:8px;overflow:hidden;">`;

    // White keys
    for (const k of layout.keys) {
      if (k.isBlack) continue;
      const kx = k.x * unitW;
      const kw = k.width * unitW;
      const hi = highlight[k.midi];
      const fill = hi && hi.fill ? hi.fill : (k.midi === 60 ? "#fff2cc" : "#f7f7f2");
      const cursor = interactive ? "cursor:pointer;" : "";
      svg += `<rect data-midi="${k.midi}" x="${kx.toFixed(2)}" y="0" width="${kw.toFixed(2)}" height="${H}" fill="${fill}" stroke="#4c5360" stroke-width="1" style="${cursor}"/>`;
      if (k.midi === 60) {
        svg += `<rect x="${(kx + 2).toFixed(2)}" y="${H - 6}" width="${(kw - 4).toFixed(2)}" height="5" fill="#e09a18" pointer-events="none"/>`;
      }
      if (showLabels) {
        const lbl = Geom.midiToPitchName(k.midi, preferFlats);
        const col = k.midi === 60 ? "#8a5200" : "#3a404c";
        svg += `<text x="${(kx + kw / 2).toFixed(2)}" y="${H - 8}" text-anchor="middle" font-size="10.5" font-weight="${k.midi % 12 === 0 ? 700 : 500}" fill="${col}" pointer-events="none">${lbl}</text>`;
      }
      if (hi && hi.badge) {
        const cy = blackH + (H - blackH) * 0.30;
        svg += `<circle cx="${(kx + kw / 2).toFixed(2)}" cy="${cy.toFixed(1)}" r="9.5" fill="${hi.badgeFill || "#2f7ae5"}" pointer-events="none"/>`;
        svg += `<text x="${(kx + kw / 2).toFixed(2)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="800" fill="#fff" pointer-events="none">${hi.badge}</text>`;
      }
    }

    // Black keys
    for (const k of layout.keys) {
      if (!k.isBlack) continue;
      const kx = k.x * unitW;
      const kw = k.width * unitW;
      const hi = highlight[k.midi];
      const fill = hi && hi.fill ? hi.fill : "#181b20";
      const cursor = interactive ? "cursor:pointer;" : "";
      svg += `<rect data-midi="${k.midi}" x="${kx.toFixed(2)}" y="0" width="${kw.toFixed(2)}" height="${blackH.toFixed(1)}" rx="3" fill="${fill}" stroke="#080a0d" stroke-width="1" style="${cursor}"/>`;
      if (showLabels && !(hi && hi.badge && hi.badge === Geom.midiToPitchName(k.midi, preferFlats).slice(0, -1))) {
        const pcLbl = Geom.midiToPitchName(k.midi, preferFlats).slice(0, -1);
        svg += `<text x="${(kx + kw / 2).toFixed(2)}" y="${(blackH - 8).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${hi ? "#fff" : "#ccd4e2"}" pointer-events="none">${pcLbl}</text>`;
      }
      if (hi && hi.badge) {
        const cy = blackH * 0.46;
        svg += `<circle cx="${(kx + kw / 2).toFixed(2)}" cy="${cy.toFixed(1)}" r="9.5" fill="#fff" pointer-events="none"/>`;
        svg += `<text x="${(kx + kw / 2).toFixed(2)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="800" fill="${hi.badgeFill || "#154682"}" pointer-events="none">${hi.badge}</text>`;
      }
    }

    svg += `</svg>`;
    return svg;
  }

  function renderHandsSvg() {
    return `
      <svg viewBox="0 0 640 165" width="100%" style="display:block;">
        <rect x="0" y="0" width="640" height="165" rx="8" fill="#161a22"/>
        <!-- Left hand -->
        <text x="170" y="22" text-anchor="middle" fill="#6fb0f8" font-size="13" font-weight="700">LEFT HAND (Blue)</text>
        <rect x="112" y="102" width="116" height="46" rx="14" fill="#233b5a" stroke="#3b8de8" stroke-width="1.5"/>
        <text x="170" y="130" text-anchor="middle" fill="#b8d9fc" font-size="12" font-weight="700">5 · 4 · 3 · 2 · 1</text>
        ${[
          [5, 118, 52], [4, 144, 68], [3, 170, 74], [2, 196, 66], [1, 224, 44],
        ].map(([f, x, h]) => `
          <rect x="${x - 10}" y="${104 - h}" width="20" height="${h}" rx="9" fill="#3b8de8"/>
          <text x="${x}" y="${104 - h + 16}" text-anchor="middle" fill="#fff" font-size="13" font-weight="800">${f}</text>
        `).join("")}

        <!-- Right hand -->
        <text x="470" y="22" text-anchor="middle" fill="#82dc68" font-size="13" font-weight="700">RIGHT HAND (Green)</text>
        <rect x="412" y="102" width="116" height="46" rx="14" fill="#214626" stroke="#5ec242" stroke-width="1.5"/>
        <text x="470" y="130" text-anchor="middle" fill="#c7f2ba" font-size="12" font-weight="700">1 · 2 · 3 · 4 · 5</text>
        ${[
          [1, 416, 44], [2, 444, 66], [3, 470, 74], [4, 496, 68], [5, 522, 52],
        ].map(([f, x, h]) => `
          <rect x="${x - 10}" y="${104 - h}" width="20" height="${h}" rx="9" fill="#5ec242"/>
          <text x="${x}" y="${104 - h + 16}" text-anchor="middle" fill="#0d220d" font-size="13" font-weight="800">${f}</text>
        `).join("")}
      </svg>`;
  }

  function renderFallingNotesGuideSvg() {
    return `
      <svg viewBox="0 0 640 165" width="100%" style="display:block;">
        <rect x="0" y="0" width="640" height="165" rx="8" fill="#16191f"/>
        <!-- Strike line -->
        <line x1="20" y1="138" x2="620" y2="138" stroke="#ef6666" stroke-width="3"/>
        <text x="530" y="155" fill="#ef8888" font-size="11" font-weight="700">Red strike line = PRESS NOW</text>

        <!-- Vertical guides -->
        <line x1="115" y1="10" x2="115" y2="138" stroke="rgba(59,141,232,0.35)" stroke-dasharray="4 4"/>
        <line x1="285" y1="10" x2="285" y2="138" stroke="rgba(94,194,66,0.35)" stroke-dasharray="4 4"/>
        <line x1="345" y1="10" x2="345" y2="138" stroke="rgba(94,194,66,0.35)" stroke-dasharray="4 4"/>

        <!-- Long blue LH bar -->
        <rect x="96" y="42" width="38" height="96" rx="6" fill="#3b8de8"/>
        <text x="115" y="108" text-anchor="middle" fill="#fff" font-size="16" font-weight="800">2</text>
        <text x="115" y="124" text-anchor="middle" fill="#dceeff" font-size="11" font-weight="600">E♭3</text>
        <text x="145" y="64" fill="#a8c8f5" font-size="11">Long bar = hold longer</text>
        <text x="145" y="80" fill="#a8c8f5" font-size="11">Release when top edge passes line</text>

        <!-- Short green RH bar aligned at bottom -->
        <rect x="266" y="96" width="38" height="42" rx="6" fill="#5ec242"/>
        <text x="285" y="114" text-anchor="middle" fill="#0d220d" font-size="16" font-weight="800">3</text>
        <text x="285" y="129" text-anchor="middle" fill="#0d220d" font-size="11" font-weight="600">G4</text>

        <!-- Next green bar above -->
        <rect x="326" y="46" width="38" height="46" rx="6" fill="#5ec242"/>
        <text x="345" y="66" text-anchor="middle" fill="#0d220d" font-size="16" font-weight="800">4</text>
        <text x="345" y="81" text-anchor="middle" fill="#0d220d" font-size="11" font-weight="600">A♭4</text>

        <!-- Yellow shift badge -->
        <rect x="372" y="66" width="86" height="22" rx="5" fill="#f4c430"/>
        <text x="415" y="81" text-anchor="middle" fill="#181408" font-size="11" font-weight="800">RH → 2 on B♭4</text>
        <text x="466" y="81" fill="#f4d576" font-size="11">Move hand only when shown</text>

        <!-- Aligned bottoms callout -->
        <line x1="115" y1="146" x2="285" y2="146" stroke="#9be580" stroke-width="1.5"/>
        <text x="200" y="159" text-anchor="middle" fill="#b4f09d" font-size="11" font-weight="700">Aligned bottom edges = press together</text>
      </svg>`;
  }

  class StartHereGuide {
    constructor(modalEl, audioEngine) {
      this.modalEl = modalEl;
      this.audio = audioEngine;
      this.activeTab = 0;
      this.tabs = [
        { id: "keys",     label: "1. Black Keys" },
        { id: "notes",    label: "2. Middle C & Flats" },
        { id: "fingers",  label: "3. Fingers 1–5" },
        { id: "bars",     label: "4. Falling Notes" },
        { id: "play",     label: "5. Hold & Chords" },
        { id: "practice", label: "6. How to Practise" },
      ];
      this.drillTarget = null;
      this.drillStep = 0;
    }

    open() {
      this.modalEl.classList.remove("hidden");
      this.render();
    }

    close() {
      this.modalEl.classList.add("hidden");
    }

    render() {
      const tabBar = this.modalEl.querySelector("#guide-tabs");
      const content = this.modalEl.querySelector("#guide-content");

      tabBar.innerHTML = this.tabs.map((t, i) =>
        `<button class="tab-btn ${i === this.activeTab ? "active" : ""}" data-tab="${i}">${t.label}</button>`
      ).join("");

      tabBar.querySelectorAll(".tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          this.activeTab = Number(btn.dataset.tab);
          this.drillStep = 0;
          this.render();
        });
      });

      if (this.activeTab === 0) this._renderTabBlackKeys(content);
      else if (this.activeTab === 1) this._renderTabMiddleCFlats(content);
      else if (this.activeTab === 2) this._renderTabFingers(content);
      else if (this.activeTab === 3) this._renderTabBars(content);
      else if (this.activeTab === 4) this._renderTabHoldChords(content);
      else this._renderTabPractice(content);
    }

    _wireInteractiveKeyboard(container, onKeyTap) {
      container.querySelectorAll("rect[data-midi]").forEach(rect => {
        rect.addEventListener("pointerdown", async (e) => {
          e.preventDefault();
          const midi = Number(rect.getAttribute("data-midi"));
          await this.audio.unlock();
          this.audio.playImmediate(midi, 88, 0.7);
          if (onKeyTap) onKeyTap(midi, rect);
        });
      });
    }

    _renderTabBlackKeys(el) {
      el.innerHTML = `
        <p><strong>Do not count keys from the left end.</strong> Use the repeating groups of <strong>2 black keys</strong> and <strong>3 black keys</strong> as landmarks:</p>
        <p>• <strong>C</strong> is always the white key immediately to the left of a group of <strong>2 black keys</strong>.<br>
           • <strong>F</strong> is always the white key immediately to the left of a group of <strong>3 black keys</strong>.</p>
        <div class="guide-diagram" id="g-kb-1">
          ${renderSvgKeyboard(48, 71, {
            interactive: true,
            showLabels: false,
            highlight: {
              48: { fill: "#d9f4cf", badge: "C", badgeFill: "#3d9927" },
              60: { fill: "#fff2cc", badge: "C4", badgeFill: "#d48a0c" },
              53: { fill: "#dcecff", badge: "F", badgeFill: "#2f7ae5" },
              65: { fill: "#dcecff", badge: "F", badgeFill: "#2f7ae5" },
            },
          })}
        </div>
        <div class="guide-exercise">
          <strong>Try it now:</strong> Tap any <strong>C</strong> key (left of 2 black keys), then tap any <strong>F</strong> key (left of 3 black keys). You will hear the pitch!
          <div class="guide-feedback" id="g-fb-1">Waiting for your tap…</div>
        </div>
      `;
      const fb = el.querySelector("#g-fb-1");
      let foundC = false, foundF = false;
      this._wireInteractiveKeyboard(el.querySelector("#g-kb-1"), (midi) => {
        const pc = midi % 12;
        const name = Geom.midiToPitchName(midi, true);
        if (pc === 0) {
          foundC = true;
          fb.className = "guide-feedback ok";
          fb.textContent = foundF ? `Great! You tapped ${name}. You found both C and F!` : `Nice! That is ${name} (left of 2 black keys). Now tap any F (left of 3 black keys).`;
        } else if (pc === 5) {
          foundF = true;
          fb.className = "guide-feedback ok";
          fb.textContent = foundC ? `Great! You tapped ${name}. You found both C and F!` : `Nice! That is ${name} (left of 3 black keys). Now tap any C (left of 2 black keys).`;
        } else {
          fb.className = "guide-feedback hint";
          fb.textContent = `That key is ${name}. Look immediately left of the 2-black-key group for C, or left of the 3-black-key group for F.`;
        }
      });
    }

    _renderTabMiddleCFlats(el) {
      el.innerHTML = `
        <p>White keys repeat the letters <strong>C – D – E – F – G – A – B</strong> from left (low) to right (high). Each repeat gets a higher <strong>octave number</strong>. <strong>Middle C (C4)</strong> sits near the centre of your piano and is tinted warm gold in this app.</p>
        <p>• A <strong>flat (♭)</strong> means <strong>one key to the left</strong> (black or white). For example, <strong>E♭4</strong> is the black key directly left of E4. (Even C♭ simply means the white key B!)</p>
        <p>• A <strong>sharp (♯)</strong> means <strong>one key to the right</strong>. For example, F♯4 and G♭4 are the same black key.</p>
        <div class="guide-diagram" id="g-kb-2">
          ${renderSvgKeyboard(60, 72, {
            interactive: true,
            preferFlats: true,
            highlight: {
              63: { fill: "#5ec242", badge: "E♭", badgeFill: "#1b5412" },
              68: { fill: "#5ec242", badge: "A♭", badgeFill: "#1b5412" },
              70: { fill: "#5ec242", badge: "B♭", badgeFill: "#1b5412" },
            },
          })}
        </div>
        <div class="guide-exercise">
          <strong>Try the E♭-major black keys:</strong> Tap <strong>E♭4</strong>, then <strong>A♭4</strong>, then <strong>B♭4</strong> on the diagram above.
          <div class="guide-feedback" id="g-fb-2">Step 1: Tap E♭4 (the right black key in the group of 2).</div>
        </div>
      `;
      const seq = [
        { midi: 63, name: "E♭4", next: "Step 2: Now tap A♭4 (middle black key in the group of 3)." },
        { midi: 68, name: "A♭4", next: "Step 3: Now tap B♭4 (right black key in the group of 3)." },
        { midi: 70, name: "B♭4", next: "Done! You just found all three flats of E♭ major." },
      ];
      let idx = 0;
      const fb = el.querySelector("#g-fb-2");
      this._wireInteractiveKeyboard(el.querySelector("#g-kb-2"), (midi) => {
        if (idx >= seq.length) idx = 0;
        const target = seq[idx];
        if (midi === target.midi) {
          fb.className = "guide-feedback ok";
          fb.textContent = `✓ ${target.name}! ${target.next}`;
          idx++;
        } else {
          fb.className = "guide-feedback hint";
          fb.textContent = `You tapped ${Geom.midiToPitchName(midi, true)}. Look for ${target.name} (one key left of ${target.name[0]}4).`;
        }
      });
    }

    _renderTabFingers(el) {
      el.innerHTML = `
        <p>Both hands use the exact same numbers: <strong>1 = thumb, 2 = index, 3 = middle, 4 = ring, 5 = little finger</strong>.</p>
        <p>Notice they are mirrored: on the <strong>left hand</strong>, finger <strong>5</strong> is on the far left and thumb <strong>1</strong> is on the right. On the <strong>right hand</strong>, thumb <strong>1</strong> is on the left and finger <strong>5</strong> is on the right.</p>
        <div class="guide-diagram">${renderHandsSvg()}</div>
        <p><strong>Relaxed hand posture:</strong> Sit so your elbows are level with the keys. Keep your shoulders loose, wrists level (not drooping), and fingers gently curved as if holding a small orange. Press each key smoothly to the bottom, then relax.</p>
      `;
    }

    _renderTabBars(el) {
      el.innerHTML = `
        <p>Falling notes travel down toward the <strong>red strike line</strong> right above the piano keys:</p>
        <div class="guide-diagram">${renderFallingNotesGuideSvg()}</div>
        <p>• <strong>Blue = Left Hand</strong>, <strong>Green = Right Hand</strong>.<br>
           • The <strong>big bold number</strong> inside each bar is your <strong>finger (1–5)</strong>. The smaller label is the <strong>key name (e.g. G4, E♭3)</strong>.<br>
           • Faint vertical lines trace distant notes straight down to their exact key.<br>
           • A <strong>yellow sign</strong> means your fingers cannot reach the next key: lift and move the whole hand. <strong>RH → 2 on B♭4</strong> = move the right hand up (→) and put finger 2 on B♭4. ← means move down. Tap the sign to see the new hand place.<br>
           • A <strong>purple dashed chord with a "roll" tag</strong> is too wide for one hand. Play its notes quickly from low to high, or leave out a middle note.</p>
      `;
    }

    _renderTabHoldChords(el) {
      el.innerHTML = `
        <p><strong>Press, Hold, Release:</strong> Press a key the moment the bar's <strong>bottom edge</strong> touches the red strike line. Keep holding the key down while the bar passes through the line. Lift your finger when the <strong>top edge</strong> finishes.</p>
        <p><strong>Simultaneous notes (chords):</strong> When two or more bars have their bottom edges aligned horizontally, press those keys together at the exact same moment.</p>
        <div class="guide-diagram" id="g-kb-5">
          ${renderSvgKeyboard(55, 72, {
            interactive: true,
            preferFlats: true,
            highlight: {
              63: { fill: "#78d65c", badge: "1", badgeFill: "#1b5412" },
              67: { fill: "#78d65c", badge: "3", badgeFill: "#1b5412" },
              70: { fill: "#78d65c", badge: "5", badgeFill: "#1b5412" },
            },
          })}
        </div>
        <div class="guide-exercise">
          <div class="row">
            <button class="btn btn-primary" id="btn-hear-chord">▶ Hear E♭ Major Chord (E♭4 + G4 + B♭4)</button>
            <button class="btn" id="btn-hear-arp">▶ Hear One-by-One</button>
          </div>
          <div class="guide-feedback" id="g-fb-5">Tap the buttons or keys above to compare single notes vs a simultaneous chord.</div>
        </div>
      `;
      this._wireInteractiveKeyboard(el.querySelector("#g-kb-5"), (midi) => {
        el.querySelector("#g-fb-5").textContent = `Played ${Geom.midiToPitchName(midi, true)}.`;
      });
      el.querySelector("#btn-hear-chord").addEventListener("click", async () => {
        await this.audio.unlock();
        const t = this.audio.now + 0.03;
        [63, 67, 70].forEach(m => this.audio.scheduleNote(m, 82, t, 1.5));
        el.querySelector("#g-fb-5").className = "guide-feedback ok";
        el.querySelector("#g-fb-5").textContent = "Playing E♭4 (F1) + G4 (F3) + B♭4 (F5) together!";
      });
      el.querySelector("#btn-hear-arp").addEventListener("click", async () => {
        await this.audio.unlock();
        const t = this.audio.now + 0.03;
        [63, 67, 70].forEach((m, i) => this.audio.scheduleNote(m, 82, t + i * 0.45, 0.7));
        el.querySelector("#g-fb-5").className = "guide-feedback ok";
        el.querySelector("#g-fb-5").textContent = "Playing E♭4 → G4 → B♭4 one at a time.";
      });
    }

    _renderTabPractice(el) {
      el.innerHTML = `
        <p><strong>The fastest beginner routine (4 simple steps):</strong></p>
        <p>1. <strong>Pick one short phrase</strong> (e.g. Phrase 1) and turn on <strong>Step-by-Step</strong> mode.<br>
           2. Switch to <strong>Right Hand Only</strong> and step through every note slowly until your fingers feel comfortable.<br>
           3. Switch to <strong>Left Hand Only</strong> and learn the bass keys separately.<br>
           4. Switch to <strong>Both Hands</strong> at <strong>50% speed</strong> with <strong>Loop Phrase</strong> turned on. Only raise speed (75% → 100%) when it feels relaxed.</p>
        <div class="guide-exercise">
          <strong>Remember:</strong> Tap <strong>Hide</strong> on the floating menu anytime to clear the entire iPad screen while you practise. Tap the small <strong>Controls</strong> button in the top-right corner to bring it back.
        </div>
      `;
    }
  }

  global.StartHereGuide = StartHereGuide;
  global.renderMiniSvgKeyboard = renderSvgKeyboard;
})(typeof window !== "undefined" ? window : globalThis);
