// Human-like Japanese Neural MP3 + Web Speech API Hybrid Audio Engine
// Supports iOS Safari (iPhone/iPad) & Android Chrome / Samsung Internet (Galaxy S24 Ultra)
// Features: Nanami (female) / Keita (male) Neural MP3, pitch-preserving slow playback (0.72x),
// seamless Web Speech API fallback, 3x shadowing repeat, and Model -> User A/B comparison.

const MP3_RATE_MAP = {
  normal: 1.0,
  slow: 0.72
};

const TTS_RATE_MAP = {
  normal: 0.95,
  slow: 0.6
};

class AudioEngine {
  constructor() {
    this.rateMode = 'normal';
    this.voiceMode = 'female'; // 'female' | 'male' | 'system'
    this.manifest = null;
    this.manifestLoaded = false;
    this.manifestPromise = null;

    this.jaVoice = null;
    this.voicesLoaded = false;
    this.unlocked = false;
    this.audioCtx = null;

    // Singleton HTMLAudioElement preserves iOS Safari / Android Chrome gesture unlock
    this.player = typeof Audio !== 'undefined' ? new Audio() : null;
    if (this.player) {
      this.player.preload = 'auto';
      this.player.playsInline = true;
    }

    this.activeTimer = null;
    this.sequenceToken = 0;
    this.isLooping = false;
    this.hasShownFallbackNotice = false;
    this.onMissingVoiceNotice = null;
    this.onManifestReady = null;

    this._initVoices();
    this._bindUnlockOnce();
  }

  async loadManifest(url = './audio/audio-manifest.json') {
    if (this.manifestLoaded) return this.manifest;
    if (this.manifestPromise) return this.manifestPromise;

    this.manifestPromise = fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json && typeof json === 'object') {
          this.manifest = json;
        }
        this.manifestLoaded = true;
        if (typeof this.onManifestReady === 'function') {
          this.onManifestReady(this.manifest);
        }
        return this.manifest;
      })
      .catch(() => {
        this.manifestLoaded = true;
        return null;
      });

    return this.manifestPromise;
  }

  setRateMode(mode) {
    this.rateMode = mode === 'slow' ? 'slow' : 'normal';
  }

  getRateMode() {
    return this.rateMode;
  }

  setVoiceMode(mode) {
    if (['female', 'male', 'system'].includes(mode)) {
      this.voiceMode = mode;
    }
  }

  getVoiceMode() {
    return this.voiceMode;
  }

  getVoiceMeta() {
    const defaultMeta = {
      female: { id: 'female', label: '七海（女聲）' },
      male: { id: 'male', label: '慶太（男聲）' },
      system: { id: 'system', label: '系統語音' }
    };
    const mVoices = this.manifest?.voices || {};
    return {
      female: mVoices.female || defaultMeta.female,
      male: mVoices.male || defaultMeta.male,
      system: defaultMeta.system
    };
  }

  hasMaleSupport() {
    return Boolean(this.manifest?.male && Object.keys(this.manifest.male).length > 0);
  }

  resolveAudioUrl(text, voiceOverride) {
    const voice = voiceOverride || this.voiceMode;
    if (!text || voice === 'system' || !this.manifest) return null;

    const clean = String(text).trim();
    if (!clean) return null;

    const primaryMap = this.manifest[voice];
    if (primaryMap && typeof primaryMap[clean] === 'string') {
      return { url: primaryMap[clean], voiceUsed: voice };
    }

    // If male voice doesn't have a specific word MP3, fall back to female Neural MP3 first
    if (voice === 'male' && this.manifest.female && typeof this.manifest.female[clean] === 'string') {
      return { url: this.manifest.female[clean], voiceUsed: 'female' };
    }

    return null;
  }

  getAudioSourceInfo(text, voiceOverride) {
    const voice = voiceOverride || this.voiceMode;
    if (voice === 'system') {
      return { isHuman: false, label: '系統語音', voiceUsed: 'system' };
    }
    const resolved = this.resolveAudioUrl(text, voice);
    if (resolved) {
      const metaLabel = this.manifest?.voices?.[resolved.voiceUsed]?.label;
      const fallbackName = resolved.voiceUsed === 'male' ? '慶太（男聲）' : '七海（女聲）';
      return {
        isHuman: true,
        label: `真人感語音・${metaLabel || fallbackName}`,
        voiceUsed: resolved.voiceUsed
      };
    }
    return { isHuman: false, label: '系統語音', voiceUsed: 'system' };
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
    // Normalize both ja-JP and ja_JP (Samsung TTS & Android WebView often use underscore)
    const jaVoices = voices.filter((v) => {
      const lang = (v.lang || '').toLowerCase().replace(/_/g, '-');
      return lang === 'ja-jp' || lang.startsWith('ja');
    });
    if (jaVoices.length === 0) return null;

    const preferredNames = [
      'google 日本語',
      'google japanese',
      'samsung japanese',
      'samsung tts',
      'kyoko',
      'o-ren',
      'otoya',
      'nanami',
      'haruka',
      'sayaka'
    ];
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
        const synth = window.speechSynthesis;
        if (synth.paused && typeof synth.resume === 'function') {
          synth.resume();
        }
        const voices = synth.getVoices() || [];
        if (voices.length > 0) {
          this.voicesLoaded = true;
          this.jaVoice = this._pickJapaneseVoice(voices);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  stopAll() {
    this.sequenceToken += 1;
    this.isLooping = false;

    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }

    if (this.player) {
      try {
        this.player.onended = null;
        this.player.onerror = null;
        this.player.pause();
        this.player.currentTime = 0;
      } catch {
        // Ignore
      }
    }

    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
      }
    } catch {
      // Ignore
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

  _playUrlOnce(url, playbackRate = 1.0, token) {
    return new Promise((resolve, reject) => {
      if (!this.player) {
        reject(new Error('HTMLAudioElement unavailable'));
        return;
      }

      const audio = this.player;
      let settled = false;
      let safetyTimer = null;

      const cleanup = () => {
        if (safetyTimer) {
          clearTimeout(safetyTimer);
          safetyTimer = null;
        }
        audio.onended = null;
        audio.onerror = null;
      };

      const done = (ok, err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (ok) resolve();
        else reject(err || new Error('Audio playback failed'));
      };

      try {
        audio.pause();
        audio.src = url;
        audio.playbackRate = playbackRate;
        // Preserve natural pitch on slow playback across Safari, Chrome, Firefox
        if ('preservesPitch' in audio) audio.preservesPitch = true;
        if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
        if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;

        audio.onended = () => done(true);
        audio.onerror = () => done(false, new Error('Audio element error'));

        safetyTimer = setTimeout(() => {
          if (token === this.sequenceToken) done(true);
        }, 8000);

        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.catch((err) => done(false, err));
        }
      } catch (err) {
        done(false, err);
      }
    });
  }

  _speakWebSpeechOnce(text, rateMode, token) {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        this._handleFallback();
        setTimeout(resolve, 260);
        return;
      }

      try {
        const synth = window.speechSynthesis;
        const voices = synth.getVoices() || [];
        if (voices.length > 0 && !this.jaVoice) {
          this.voicesLoaded = true;
          this.jaVoice = this._pickJapaneseVoice(voices);
        }

        const hasKnownMissingJaVoice = this.voicesLoaded && voices.length > 0 && !this.jaVoice;

        if (synth.paused && typeof synth.resume === 'function') {
          try { synth.resume(); } catch { /* ignore */ }
        }

        const needsCancelDelay = synth.speaking || synth.pending;
        if (needsCancelDelay) {
          synth.cancel();
        }

        const startSpeaking = () => {
          if (token !== this.sequenceToken) {
            resolve();
            return;
          }
          try {
            if (typeof synth.resume === 'function') {
              try { synth.resume(); } catch { /* ignore */ }
            }

            const utterance = new SpeechSynthesisUtterance(text);
            const effectiveMode = rateMode || this.rateMode;
            utterance.lang = 'ja-JP';
            utterance.rate = TTS_RATE_MAP[effectiveMode] ?? TTS_RATE_MAP.normal;
            utterance.pitch = 1.0;
            utterance.volume = 1.0;

            if (this.jaVoice) {
              utterance.voice = this.jaVoice;
              if (this.jaVoice.lang) utterance.lang = this.jaVoice.lang;
            }

            let ended = false;
            const finish = () => {
              if (ended) return;
              ended = true;
              resolve();
            };

            utterance.onend = finish;
            utterance.onerror = () => {
              this.playTone(523.25, 0.14, 'sine', 0.06);
              finish();
            };

            synth.speak(utterance);
            setTimeout(finish, Math.max(1100, text.length * 420));

            if (hasKnownMissingJaVoice && !this.hasShownFallbackNotice) {
              this.hasShownFallbackNotice = true;
              if (typeof this.onMissingVoiceNotice === 'function') {
                this.onMissingVoiceNotice();
              }
            }
          } catch {
            this._handleFallback();
            setTimeout(resolve, 260);
          }
        };

        if (needsCancelDelay) {
          this.activeTimer = setTimeout(startSpeaking, 55);
        } else {
          startSpeaking();
        }
      } catch {
        this._handleFallback();
        setTimeout(resolve, 260);
      }
    });
  }

  async _playSingleClip(text, options, token) {
    const effectiveMode = options.rateMode || this.rateMode;
    const mp3Rate = MP3_RATE_MAP[effectiveMode] ?? MP3_RATE_MAP.normal;
    const resolved = this.resolveAudioUrl(text, options.voice);

    if (resolved && this.player) {
      try {
        await this._playUrlOnce(resolved.url, mp3Rate, token);
        return { ok: true, source: 'mp3', voiceUsed: resolved.voiceUsed };
      } catch {
        // Seamless fallback to Web Speech API if MP3 missing/offline/blocked
        if (token !== this.sequenceToken) return { ok: false, cancelled: true };
      }
    }

    await this._speakWebSpeechOnce(text, effectiveMode, token);
    return { ok: true, source: 'tts', voiceUsed: 'system' };
  }

  speak(text, options = {}) {
    this.unlock();
    const { onStart, onEnd } = options;

    if (!text) {
      if (onEnd) onEnd();
      return { ok: false, reason: 'empty' };
    }

    this.stopAll();
    const token = this.sequenceToken;

    if (onStart) onStart();
    this._playSingleClip(text, options, token).finally(() => {
      if (onEnd) onEnd();
    });

    const info = this.getAudioSourceInfo(text, options.voice);
    return { ok: true, isHuman: info.isHuman, sourceLabel: info.label };
  }

  async speakRepeat(text, times = 3, gapMs = 650, options = {}) {
    this.unlock();
    const { onStart, onProgress, onEnd } = options;

    if (!text) {
      if (onEnd) onEnd();
      return;
    }

    this.stopAll();
    const token = this.sequenceToken;
    this.isLooping = true;

    if (onStart) onStart();

    try {
      for (let i = 1; i <= times; i += 1) {
        if (token !== this.sequenceToken) break;
        if (onProgress) onProgress(i, times);
        await this._playSingleClip(text, options, token);
        if (token !== this.sequenceToken) break;
        if (i < times) {
          await new Promise((res) => {
            this.activeTimer = setTimeout(res, gapMs);
          });
        }
      }
    } finally {
      if (token === this.sequenceToken) {
        this.isLooping = false;
      }
      if (onEnd) onEnd();
    }
  }

  async playBlobUrl(blobUrl, options = {}) {
    this.unlock();
    const { onStart, onEnd } = options;
    if (!blobUrl) {
      if (onEnd) onEnd();
      return;
    }

    this.stopAll();
    const token = this.sequenceToken;
    if (onStart) onStart();

    try {
      await this._playUrlOnce(blobUrl, 1.0, token);
    } catch {
      // Ignore user playback failure
    } finally {
      if (onEnd) onEnd();
    }
  }

  async playComparison(text, userBlobUrl, options = {}) {
    this.unlock();
    const { gapMs = 450, onStage, onEnd } = options;

    if (!text || !userBlobUrl) {
      if (onEnd) onEnd();
      return;
    }

    this.stopAll();
    const token = this.sequenceToken;

    try {
      if (onStage) onStage('model');
      await this._playSingleClip(text, options, token);
      if (token !== this.sequenceToken) return;

      await new Promise((res) => {
        this.activeTimer = setTimeout(res, gapMs);
      });
      if (token !== this.sequenceToken) return;

      if (onStage) onStage('user');
      await this._playUrlOnce(userBlobUrl, 1.0, token);
    } catch {
      // Non-fatal
    } finally {
      if (onEnd) onEnd();
    }
  }

  _handleFallback() {
    this.playTone(523.25, 0.16, 'sine', 0.07);
    if (!this.hasShownFallbackNotice) {
      this.hasShownFallbackNotice = true;
      if (typeof this.onMissingVoiceNotice === 'function') {
        this.onMissingVoiceNotice();
      }
    }
  }
}

export const audioEngine = new AudioEngine();
