/**
 * Procedural Web Audio synthesizer for Aether Dust LAN.
 * - Generates delicate crystalline jingling chimes when particles are dragged by hand motion.
 * - Adds a subtle resonant orb hum when gathering stardust (pinch / fist).
 * - Adds an ethereal Patronus swell when cast (if Patronus is enabled).
 * - Built specifically to unlock and resume reliably on Smart TV browsers.
 */

// Dreamy D-Lydian / fairy-dust crystalline chime frequencies (Hz)
const JINGLE_SCALE = [
  587.33, // D5
  659.25, // E5
  739.99, // F#5
  880.0,  // A5
  987.77, // B5
  1174.66, // D6
  1318.51, // E6
  1479.98, // F#6
  1760.0,  // A6
  1975.53, // B6
  2349.32, // D7
  2637.02, // E7
];

export class AetherAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.muted = false;
    this.volume = 0.72;
    this.lastChimeMs = 0;
    this.scaleCursor = 0;

    // Continuous subtle gather-orb shimmer nodes
    this.orbOsc = null;
    this.orbGain = null;
  }

  isUnlocked() {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  /**
   * Must be called from a user gesture (click / touch / TV remote OK/Enter)
   * so Smart TV & mobile browsers allow Web Audio output.
   */
  async unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Will retry on next interaction
      }
    }

    // Play a 1-sample silent buffer to satisfy strict Safari/TV autoplay policies
    try {
      const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.masterGain);
      src.start(0);
    } catch {
      // Ignore
    }

    return this.ctx.state === 'running';
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : this.volume,
        this.ctx.currentTime,
        0.04,
      );
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol) || 0.72));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
  }

  /**
   * Short welcoming chime played when the user activates TV Sound.
   */
  playUnlockChime() {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    [587.33, 880.0, 1174.66, 1479.98].forEach((freq, i) => {
      this.triggerBellVoice(freq, now + i * 0.065, 0.09, 0.7, (i - 1.5) * 0.25);
    });
  }

  /**
   * Called each animation frame from the TV stardust engine.
   * Modulates crystalline jingling chimes based on hand drag velocity & stirred particle energy.
   *
   * @param {number} speed - Normalized hand drag speed (0..4+)
   * @param {number} energy - Stirred stardust energy (0..1)
   * @param {number} panX - Stereo pan (-1 left to +1 right)
   * @param {boolean} isGathering - True when hand is pinching/closed fist
   */
  updateDragSound(speed, energy, panX = 0, isGathering = false) {
    if (this.muted || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
      return;
    }

    const nowMs = performance.now();
    const clampedSpeed = Math.min(3.5, Math.max(0, speed));
    const activity = Math.min(1, clampedSpeed * 0.55 + energy * 0.45);

    // Subtle crystalline jingle threshold when hand moves through stardust
    if (activity > 0.09) {
      // Higher drag speed -> faster sparkling chime cascade (65ms..230ms interval)
      const minInterval = Math.max(62, 230 - activity * 168);
      if (nowMs - this.lastChimeMs >= minInterval) {
        this.lastChimeMs = nowMs;

        // Pick sparkling notes drifting smoothly along the scale
        const step = Math.random() < 0.7 ? (Math.random() < 0.5 ? 1 : 2) : -1;
        const speedBias = Math.floor(activity * 5);
        this.scaleCursor =
          (this.scaleCursor + step + JINGLE_SCALE.length) % (JINGLE_SCALE.length - 3);
        const noteIdx = Math.min(
          JINGLE_SCALE.length - 1,
          Math.max(0, this.scaleCursor + speedBias),
        );
        const baseFreq = JINGLE_SCALE[noteIdx] * (1 + (Math.random() - 0.5) * 0.008);

        const gain = 0.025 + activity * 0.085;
        const decay = 0.35 + (1 - activity) * 0.45;
        const pan = Math.max(-0.85, Math.min(0.85, panX));

        this.triggerBellVoice(baseFreq, this.ctx.currentTime, gain, decay, pan);

        // On brisk sweeps, add a delicate high-harmonic sparkle twin
        if (activity > 0.45 && Math.random() < 0.55) {
          const twinFreq = JINGLE_SCALE[Math.min(JINGLE_SCALE.length - 1, noteIdx + 2)];
          this.triggerBellVoice(
            twinFreq,
            this.ctx.currentTime + 0.028,
            gain * 0.55,
            decay * 0.85,
            Math.max(-0.9, Math.min(0.9, pan + (Math.random() - 0.5) * 0.2)),
          );
        }
      }
    }

    // Gentle resonant harmonic hum while gathering a levitating stardust orb
    this.updateGatherHum(isGathering ? Math.max(0.25, activity) : 0);
  }

  /**
   * Synthesizes a single crystalline bell/wind-chime jingle voice (fundamental + metallic shimmer overtone).
   */
  triggerBellVoice(freq, startTime, peakGain, duration, pan = 0) {
    if (!this.ctx || !this.masterGain) return;

    const fund = this.ctx.createOscillator();
    const overtone = this.ctx.createOscillator();
    const fundGain = this.ctx.createGain();
    const overGain = this.ctx.createGain();

    fund.type = 'sine';
    fund.frequency.setValueAtTime(freq, startTime);

    // Classic crystalline chime / bell shimmer ratio (~2.756x)
    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(freq * 2.756, startTime);

    fundGain.gain.setValueAtTime(0.0001, startTime);
    fundGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.008);
    fundGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    overGain.gain.setValueAtTime(0.0001, startTime);
    overGain.gain.linearRampToValueAtTime(peakGain * 0.24, startTime + 0.005);
    overGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.42);

    let outputNode = this.masterGain;
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      panner.connect(this.masterGain);
      outputNode = panner;
    }

    fund.connect(fundGain).connect(outputNode);
    overtone.connect(overGain).connect(outputNode);

    fund.start(startTime);
    overtone.start(startTime);
    fund.stop(startTime + duration + 0.03);
    overtone.stop(startTime + duration * 0.45 + 0.03);
  }

  updateGatherHum(level) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (level > 0.02) {
      if (!this.orbOsc) {
        this.orbOsc = this.ctx.createOscillator();
        this.orbGain = this.ctx.createGain();
        this.orbOsc.type = 'sine';
        this.orbOsc.frequency.setValueAtTime(293.66, now); // D4 warm hum
        this.orbGain.gain.setValueAtTime(0.0001, now);
        this.orbOsc.connect(this.orbGain).connect(this.masterGain);
        this.orbOsc.start(now);
      }
      this.orbOsc.frequency.setTargetAtTime(293.66 + level * 55, now, 0.1);
      this.orbGain.gain.setTargetAtTime(0.045 * level, now, 0.08);
    } else if (this.orbGain) {
      this.orbGain.gain.setTargetAtTime(0.0001, now, 0.12);
    }
  }

  /**
   * Ethereal Patronus surge chord (only triggered when Patronus cast is enabled).
   */
  playPatronusCast() {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const chord = [293.66, 440.0, 587.33, 739.99, 1174.66, 1760.0];
    chord.forEach((freq, i) => {
      this.triggerBellVoice(freq, now + i * 0.045, 0.085, 1.45, (i - 2.5) * 0.2);
    });
  }
}
