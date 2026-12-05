// High-DPI touch, Apple Pencil (iPad) & S Pen (Galaxy S24 Ultra) handwriting canvas controller

const NIB_WIDTH_MAP = {
  fine: 4.8,
  medium: 8.0,
  bold: 12.2
};

export class WritingCanvas {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = options.onChange || (() => {});
    this.onFirstPenDetect = options.onFirstPenDetect || null;
    this.onPalmRejected = options.onPalmRejected || null;
    this.inkColor = options.inkColor || '#2B2D42';
    this.stylusOnly = Boolean(options.stylusOnly);
    this.nibSize = NIB_WIDTH_MAP[options.nibSize] ? options.nibSize : 'medium';
    this.baseWidth = NIB_WIDTH_MAP[this.nibSize];

    this.hasDetectedPen = false;
    this.lastPenActivityAt = 0;
    this.strokes = [];
    this.currentStroke = null;
    this.activePointerId = null;
    this.cssWidth = 300;
    this.cssHeight = 300;
    this.dpr = 1;

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onTouchPrevent = this._handleTouchPrevent.bind(this);
    this._onResize = this.resize.bind(this);

    this._bindEvents();
    this.resize();
  }

  setStylusOnly(enabled) {
    this.stylusOnly = Boolean(enabled);
  }

  setNibSize(size) {
    if (!NIB_WIDTH_MAP[size]) return;
    this.nibSize = size;
    this.baseWidth = NIB_WIDTH_MAP[size];
  }

  _bindEvents() {
    const c = this.canvas;
    // Enforce touch-action none even at element style level as extra guard
    c.style.touchAction = 'none';

    c.addEventListener('pointerdown', this._onPointerDown);
    c.addEventListener('pointermove', this._onPointerMove);
    c.addEventListener('pointerup', this._onPointerUp);
    c.addEventListener('pointercancel', this._onPointerUp);

    // Extra iOS Safari & Android Chrome guard against accidental scroll during drawing
    c.addEventListener('touchstart', this._onTouchPrevent, { passive: false });
    c.addEventListener('touchmove', this._onTouchPrevent, { passive: false });

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(c.parentElement || c);
    }
    window.addEventListener('resize', this._onResize);
  }

  destroy() {
    const c = this.canvas;
    c.removeEventListener('pointerdown', this._onPointerDown);
    c.removeEventListener('pointermove', this._onPointerMove);
    c.removeEventListener('pointerup', this._onPointerUp);
    c.removeEventListener('pointercancel', this._onPointerUp);
    c.removeEventListener('touchstart', this._onTouchPrevent);
    c.removeEventListener('touchmove', this._onTouchPrevent);
    window.removeEventListener('resize', this._onResize);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  _handleTouchPrevent(e) {
    if (e.cancelable) {
      e.preventDefault();
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(120, Math.round(rect.width));
    const height = Math.max(120, Math.round(rect.height));
    // Cap DPR at 3 so high-DPI screens like Galaxy S24 Ultra (3.5x-4x) stay crisp & fluid
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    if (width === this.cssWidth && height === this.cssHeight && dpr === this.dpr && this.canvas.width === Math.round(width * dpr)) {
      return;
    }

    this.cssWidth = width;
    this.cssHeight = height;
    this.dpr = dpr;

    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.redraw();
  }

  _isPointerAllowed(e) {
    const type = e.pointerType || 'mouse';
    if (this.stylusOnly) {
      // Allow S Pen / Apple Pencil ('pen') and desktop 'mouse'; ignore palm/finger 'touch'
      return type === 'pen' || type === 'mouse';
    }
    return true;
  }

  _getPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / Math.max(1, rect.width);
    const y = (e.clientY - rect.top) / Math.max(1, rect.height);
    const isPen = e.pointerType === 'pen';
    const rawPressure = typeof e.pressure === 'number' && e.pressure > 0 ? e.pressure : 0.5;
    return {
      nx: Math.max(0, Math.min(1, x)),
      ny: Math.max(0, Math.min(1, y)),
      pressure: isPen ? Math.max(0.18, Math.min(1, rawPressure)) : 0.5,
      isPen
    };
  }

  _getLineWidth(point, strokeBaseWidth) {
    const scale = Math.max(0.78, Math.min(1.38, this.cssWidth / 320));
    const base = (strokeBaseWidth || this.baseWidth) * scale;
    if (point.isPen) {
      // Smooth S Pen / Apple Pencil pressure curve
      return base * (0.6 + point.pressure * 0.9);
    }
    return base;
  }

  _handlePointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    if (!this._isPointerAllowed(e)) {
      if (e.cancelable) e.preventDefault();
      if (typeof this.onPalmRejected === 'function') {
        this.onPalmRejected({
          hasStrokes: this.strokes.length > 0,
          lastPenActivityAt: this.lastPenActivityAt
        });
      }
      return;
    }

    if (e.cancelable) e.preventDefault();

    if (e.pointerType === 'pen') {
      this.lastPenActivityAt = Date.now();
      if (!this.hasDetectedPen) {
        this.hasDetectedPen = true;
        if (typeof this.onFirstPenDetect === 'function') {
          this.onFirstPenDetect();
        }
      }
    }

    this.activePointerId = e.pointerId;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture unsupported
    }

    const pt = this._getPoint(e);
    this.currentStroke = {
      baseWidth: this.baseWidth,
      points: [pt]
    };
    this.strokes.push(this.currentStroke);

    this._drawDot(pt, this.currentStroke.baseWidth);
    this.onChange(this.strokes.length);
  }

  _handlePointerMove(e) {
    if (this.activePointerId !== e.pointerId || !this.currentStroke) return;
    if (!this._isPointerAllowed(e)) return;
    if (e.cancelable) e.preventDefault();
    if (e.pointerType === 'pen') {
      this.lastPenActivityAt = Date.now();
    }

    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const list = events && events.length > 0 ? events : [e];

    for (const ev of list) {
      const pt = this._getPoint(ev);
      const pts = this.currentStroke.points;
      const last = pts[pts.length - 1];
      const dx = (pt.nx - last.nx) * this.cssWidth;
      const dy = (pt.ny - last.ny) * this.cssHeight;
      if (dx * dx + dy * dy < 1.2) continue;
      pts.push(pt);
    }

    this.redraw();
  }

  _handlePointerUp(e) {
    if (this.activePointerId !== e.pointerId) return;
    if (e.pointerType === 'pen') {
      this.lastPenActivityAt = Date.now();
    }
    try {
      if (this.canvas.hasPointerCapture && this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    this.activePointerId = null;
    this.currentStroke = null;
    this.onChange(this.strokes.length);
  }

  _drawDot(pt, strokeBaseWidth) {
    const ctx = this.ctx;
    const x = pt.nx * this.cssWidth;
    const y = pt.ny * this.cssHeight;
    const r = this._getLineWidth(pt, strokeBaseWidth) / 2;
    ctx.save();
    ctx.fillStyle = this.inkColor;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawStroke(stroke) {
    const pts = stroke.points;
    const strokeBaseWidth = stroke.baseWidth || this.baseWidth;
    if (!pts || pts.length === 0) return;
    if (pts.length === 1) {
      this._drawDot(pts[0], strokeBaseWidth);
      return;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = this.inkColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const toX = (p) => p.nx * this.cssWidth;
    const toY = (p) => p.ny * this.cssHeight;

    for (let i = 1; i < pts.length; i += 1) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const next = pts[i + 1];

      const p0x = i === 1 ? toX(prev) : (toX(pts[i - 2]) + toX(prev)) / 2;
      const p0y = i === 1 ? toY(prev) : (toY(pts[i - 2]) + toY(prev)) / 2;
      const cx = toX(prev);
      const cy = toY(prev);
      const p1x = next ? (toX(prev) + toX(curr)) / 2 : toX(curr);
      const p1y = next ? (toY(prev) + toY(curr)) / 2 : toY(curr);

      ctx.beginPath();
      ctx.lineWidth = (this._getLineWidth(prev, strokeBaseWidth) + this._getLineWidth(curr, strokeBaseWidth)) / 2;
      ctx.moveTo(p0x, p0y);
      ctx.quadraticCurveTo(cx, cy, p1x, p1y);
      ctx.stroke();
    }

    ctx.restore();
  }

  redraw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    for (const stroke of this.strokes) {
      this._drawStroke(stroke);
    }
  }

  clear() {
    this.strokes = [];
    this.currentStroke = null;
    this.activePointerId = null;
    this.redraw();
    this.onChange(0);
  }

  undo() {
    if (this.strokes.length === 0) return false;
    this.strokes.pop();
    this.redraw();
    this.onChange(this.strokes.length);
    return true;
  }

  getStrokeCount() {
    return this.strokes.length;
  }

  hasStrokes() {
    return this.strokes.length > 0;
  }
}
