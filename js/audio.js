// iOS Safari & iPadOS friendly Japanese pronunciation & gentle feedback audio engine

const RATE_MAP = {
  normal: 0.95,
  slow: 0.6
};

class AudioEngine {
  constructor() {
    this.rateMode = 'normal';
    this.jaVoice = null;
    this.voicesLoaded = false;
    this.unlocked = false;
    this.audioCtx = null;
    this.activeTimer = null;
    this.hasShownFallbackNotice = false;
    this.onMissingVoiceNotice = null;

    this._initVoices();
    this._bindUnlockOnce();
  }

  setRateMode(mode) {
    this.rateMode = mode === 'slow' ? 'slow' : 'normal';
  }

  getRateMode() {
    return this.rateMode;
  }

  getNumericRate(overrideMode) {
    const mode = overrideMode || this.rateMode;
    return RATE_MAP[mode] ?? RATE_MAP.normal;
  }

  _initVoices() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    const load = () => {
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        if (voices.length > 0) {
          this.voicesLoaded = true;
          this.jaVoice = this._pickJapaneseVoice(voices);
        }
      } catch {
        // Ignore restricted browser environments
      }
    };

    load();
    if ('onvoiceschanged' in window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = load;
    }
  }

  _pickJapaneseVoice(voices) {
    const jaVoices = voices.filter((v) => {
      const lang = (v.lang || '').toLowerCase();
      return lang === 'ja-jp' || lang.startsWith('ja');
    });
    if (jaVoices.length === 0) return null;

    // Prefer natural iOS / macOS / Google Japanese voices
    const preferredNames = ['kyoko', 'o-ren', 'otoya', 'google 日本語', 'haruka', 'nanami', 'sayaka'];
    for (const pref of preferredNames) {
      const match = jaVoices.find((v) => (v.name || '').toLowerCase().includes(pref));
      if (match) return match;
    }

    const localJa = jaVoices.find((v) => v.localService);
    return localJa || jaVoices[0];
  }

  _bindUnlockOnce() {
    if (typeof window === 'undefined') return;
    const handler = () => {
      this.unlock();
      window.removeEventListener('pointerdown', handler, true);
      window.removeEventListener('touchstart', handler, true);
      window.removeEventListener('click', handler, true);
    };
    window.addEventListener('pointerdown', handler, true);
    window.addEventListener('touchstart', handler, true);
    window.addEventListener('click', handler, true);
  }

  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;

    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        if (!this.audioCtx) {
          this.audioCtx = new Ctx();
        }
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
        // Silent 1-sample buffer unlocks iOS Web Audio cleanly
        const buffer = this.audioCtx.createBuffer(1, 1, 22050);
        const source = this.audioCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.audioCtx.destination);
        source.start(0);
      }
    } catch {
      // Non-fatal
    }

    try {
      if ('speechSynthesis' in window) {
        const voices = window.speechSynthesis.getVoices() || [];
        if (voices.length > 0) {
          this.voicesLoaded = true;
          this.jaVoice = this._pickJapaneseVoice(voices);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  _getAudioContext() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!this.audioCtx) {
        this.audioCtx = new Ctx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  playTone(freq = 523.25, duration = 0.14, type = 'sine', volume = 0.08) {
    const ctx = this._getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch {
      // Ignore audio errors
    }
  }

  playSuccessChime() {
    this.playTone(587.33, 0.12, 'sine', 0.07);
    setTimeout(() => this.playTone(880, 0.18, 'sine', 0.07), 90);
  }

  playGentleHint() {
    this.playTone(392, 0.16, 'triangle', 0.05);
  }

  playCelebration() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      setTimeout(() => this.playTone(n, 0.22, 'sine', 0.075), idx * 100);
    });
  }

  speak(text, options = {}) {
    this.unlock();
    const { rateMode, onStart, onEnd } = options;

    if (!text) {
      if (onEnd) onEnd();
      return { ok: false, reason: 'empty' };
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      this._handleFallback(onStart, onEnd);
      return { ok: false, reason: 'unsupported' };
    }

    try {
      const synth = window.speechSynthesis;
      const voices = synth.getVoices() || [];
      if (voices.length > 0 && !this.jaVoice) {
        this.voicesLoaded = true;
        this.jaVoice = this._pickJapaneseVoice(voices);
      }

      // If browser reports voices loaded and literally none is Japanese, still try lang='ja-JP'
      // unless no voices exist at all on a headless/restricted device where we provide gentle chime fallback.
      const hasKnownMissingJaVoice = this.voicesLoaded && voices.length > 0 && !this.jaVoice;

      if (this.activeTimer) {
        clearTimeout(this.activeTimer);
        this.activeTimer = null;
      }

      const needsCancelDelay = synth.speaking || synth.pending;
      if (needsCancelDelay) {
        synth.cancel();
      }

      const startSpeaking = () => {
        try {
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = 'ja-JP';
          utterance.rate = this.getNumericRate(rateMode);
          utterance.pitch = 1.0;
          utterance.volume = 1.0;

          if (this.jaVoice) {
            utterance.voice = this.jaVoice;
          }

          let ended = false;
          const finish = () => {
            if (ended) return;
            ended = true;
            if (onEnd) onEnd();
          };

          utterance.onstart = () => {
            if (onStart) onStart();
          };
          utterance.onend = finish;
          utterance.onerror = () => {
            this.playTone(523.25, 0.14, 'sine', 0.06);
            finish();
          };

          if (onStart) onStart();
          synth.speak(utterance);

          // Safety timeout in case iOS Safari misses onend event
          setTimeout(finish, Math.max(1200, text.length * 420));

          if (hasKnownMissingJaVoice && !this.hasShownFallbackNotice) {
            this.hasShownFallbackNotice = true;
            if (typeof this.onMissingVoiceNotice === 'function') {
              this.onMissingVoiceNotice();
            }
          }
        } catch {
          this._handleFallback(onStart, onEnd);
        }
      };

      // Small delay after cancel() avoids iOS Safari dropping the next utterance
      if (needsCancelDelay) {
        this.activeTimer = setTimeout(startSpeaking, 45);
      } else {
        startSpeaking();
      }

      return { ok: true, hasJaVoice: Boolean(this.jaVoice) };
    } catch {
      this._handleFallback(onStart, onEnd);
      return { ok: false, reason: 'error' };
    }
  }

  _handleFallback(onStart, onEnd) {
    if (onStart) onStart();
    this.playTone(523.25, 0.16, 'sine', 0.07);
    if (!this.hasShownFallbackNotice) {
      this.hasShownFallbackNotice = true;
      if (typeof this.onMissingVoiceNotice === 'function') {
        this.onMissingVoiceNotice();
      }
    }
    setTimeout(() => {
      if (onEnd) onEnd();
    }, 300);
  }
}

export const audioEngine = new AudioEngine();
