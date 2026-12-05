// Pronunciation Shadowing Studio (MediaRecorder + A/B Comparison) & Minimal Pairs Blind Listening Drills

const MAX_RECORD_SECONDS = 6;

export class VoiceRecorder {
  constructor() {
    this.mediaRecorder = null;
    this.stream = null;
    this.chunks = [];
    this.recording = false;
    this.blobUrl = null;
    this.timer = null;
    this.startedAt = 0;
  }

  static isSupported() {
    return Boolean(
      typeof window !== 'undefined' &&
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function' &&
        typeof window.MediaRecorder === 'function'
    );
  }

  static pickMimeType() {
    if (typeof window === 'undefined' || typeof window.MediaRecorder !== 'function') return '';
    if (typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
    // iOS Safari prefers audio/mp4; Android Chrome & desktop prefer audio/webm
    const candidates = [
      'audio/mp4',
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus'
    ];
    for (const mime of candidates) {
      try {
        if (window.MediaRecorder.isTypeSupported(mime)) return mime;
      } catch {
        // Ignore
      }
    }
    return '';
  }

  clearRecording() {
    if (this.blobUrl) {
      try {
        URL.revokeObjectURL(this.blobUrl);
      } catch {
        // Ignore
      }
      this.blobUrl = null;
    }
  }

  getBlobUrl() {
    return this.blobUrl;
  }

  isRecording() {
    return this.recording;
  }

  _releaseStream() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.stream) {
      try {
        this.stream.getTracks().forEach((track) => track.stop());
      } catch {
        // Ignore
      }
      this.stream = null;
    }
  }

  async start({ onTick, onStop, onError } = {}) {
    if (!VoiceRecorder.isSupported()) {
      const msg = '此瀏覽器不支援本機錄音功能（仍可正常聽真人發音與連讀 3 次跟讀練習喔！）';
      if (onError) onError(msg);
      return false;
    }

    if (this.recording) {
      this.stop();
      return false;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = VoiceRecorder.pickMimeType();
      this.chunks = [];
      this.mediaRecorder = mimeType
        ? new window.MediaRecorder(this.stream, { mimeType })
        : new window.MediaRecorder(this.stream);

      this.mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.chunks.push(ev.data);
        }
      };

      this.mediaRecorder.onstop = () => {
        this.recording = false;
        this._releaseStream();
        if (this.chunks.length > 0) {
          this.clearRecording();
          const blob = new Blob(this.chunks, {
            type: this.mediaRecorder?.mimeType || mimeType || 'audio/webm'
          });
          this.blobUrl = URL.createObjectURL(blob);
          if (onStop) onStop(this.blobUrl);
        } else if (onStop) {
          onStop(null);
        }
      };

      this.mediaRecorder.onerror = () => {
        this.recording = false;
        this._releaseStream();
        if (onError) onError('錄音時遇到小狀況，請再試一次或先直接跟讀練習');
      };

      this.recording = true;
      this.startedAt = Date.now();
      this.mediaRecorder.start();

      this.timer = setInterval(() => {
        const elapsed = (Date.now() - this.startedAt) / 1000;
        if (onTick) onTick(Math.min(elapsed, MAX_RECORD_SECONDS), MAX_RECORD_SECONDS);
        if (elapsed >= MAX_RECORD_SECONDS) {
          this.stop();
        }
      }, 100);

      return true;
    } catch (err) {
      this.recording = false;
      this._releaseStream();
      let msg = '無法開啟麥克風（未授權或裝置無麥克風），仍可放心使用真人發音與連讀跟讀！';
      if (err && err.name === 'NotAllowedError') {
        msg = '尚未開啟麥克風權限：可在瀏覽器網址列允許麥克風後再試，不錄音也能直接跟讀喔！';
      } else if (err && err.name === 'NotFoundError') {
        msg = '目前裝置未偵測到麥克風，仍可使用真人示範、慢速與連讀 3 次加強發音！';
      }
      if (onError) onError(msg);
      return false;
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.mediaRecorder && this.recording) {
      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
          return;
        }
      } catch {
        // Fallback cleanup below
      }
    }
    this.recording = false;
    this._releaseStream();
  }

  destroy() {
    this.stop();
    this.clearRecording();
  }
}

export function buildBlindDrillQuestion(drill, kanaById) {
  if (!drill || !Array.isArray(drill.pairs) || drill.pairs.length === 0) return null;

  // Gather candidate pair groups with >= 2 valid kana
  const validPairs = drill.pairs
    .map((p) => ({
      note: p.note || '',
      items: (p.kanaIds || []).map((id) => kanaById.get(id)).filter(Boolean)
    }))
    .filter((p) => p.items.length >= 2);

  if (validPairs.length === 0) return null;

  const chosenPair = validPairs[Math.floor(Math.random() * validPairs.length)];
  const target = chosenPair.items[Math.floor(Math.random() * chosenPair.items.length)];

  return {
    drillId: drill.id,
    drillTitle: drill.title,
    focusTip: drill.focusTip || '',
    pairNote: chosenPair.note,
    target,
    options: chosenPair.items,
    answeredId: null,
    isCorrect: null
  };
}
