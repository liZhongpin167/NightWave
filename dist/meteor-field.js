(function (global) {
  'use strict';

  var DEFAULT_COLORS = [[133, 163, 255], [191, 150, 236], [113, 204, 214]];
  var DEFAULT_ACCENT = [172, 193, 255];
  var TAU = Math.PI * 2;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function random(min, max) {
    return min + Math.random() * (max - min);
  }

  function mix(a, b, amount) {
    return [
      a[0] + (b[0] - a[0]) * amount,
      a[1] + (b[1] - a[1]) * amount,
      a[2] + (b[2] - a[2]) * amount
    ];
  }

  function rgba(color, alpha) {
    return 'rgba(' + Math.round(color[0]) + ',' + Math.round(color[1]) + ',' +
      Math.round(color[2]) + ',' + clamp(alpha, 0, 1).toFixed(4) + ')';
  }

  function copyPalette(palette) {
    return {
      color: palette.color.map(function (color) { return color.slice(); }),
      accent: palette.accent.slice()
    };
  }

  /**
   * Sparse, slow meteors for a transparent background canvas.
   * The host owns requestAnimationFrame and calls draw(timestamp).
   * Give the canvas its CSS width and height before constructing this class.
   */
  function NightwaveMeteorField(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new TypeError('NightwaveMeteorField requires a canvas element.');
    }

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    if (!this.ctx) {
      throw new Error('A 2D canvas context is unavailable.');
    }

    canvas.style.pointerEvents = 'none';
    canvas.setAttribute('aria-hidden', 'true');

    this._active = false;
    this._destroyed = false;
    this._instrumental = false;
    this._energy = 0;
    this._displayEnergy = 0;
    this._width = 0;
    this._height = 0;
    this._pixelRatio = 1;
    this._frameCount = 0;
    this._lastTimestamp = null;
    this._nextFrameTimestamp = null;
    this._hasPainted = false;
    this._pageVisible = !global.document.hidden;
    this._intersecting = true;
    this._meteors = [];
    this._palette = { color: DEFAULT_COLORS.map(function (c) { return c.slice(); }), accent: DEFAULT_ACCENT.slice() };
    this._paletteFrom = copyPalette(this._palette);
    this._paletteTarget = copyPalette(this._palette);
    this._paletteProgress = 1;
    this._colorProbe = null;
    this._snapshot = null;

    this._mobileQuery = typeof global.matchMedia === 'function'
      ? global.matchMedia('(max-width: 700px), (pointer: coarse)')
      : null;
    this._mobile = !!(this._mobileQuery && this._mobileQuery.matches);

    var self = this;
    this._onResize = function () { self.resize(); };
    this._onVisibility = function () {
      self._pageVisible = !global.document.hidden;
      self._lastTimestamp = null;
    };
    this._onDeviceChange = function () {
      self._mobile = !!self._mobileQuery.matches;
      self._lastTimestamp = null;
      self.resize();
    };

    global.addEventListener('resize', this._onResize, { passive: true });
    global.document.addEventListener('visibilitychange', this._onVisibility);
    if (this._mobileQuery) {
      if (typeof this._mobileQuery.addEventListener === 'function') {
        this._mobileQuery.addEventListener('change', this._onDeviceChange);
      } else if (typeof this._mobileQuery.addListener === 'function') {
        this._mobileQuery.addListener(this._onDeviceChange);
      }
    }

    if (typeof global.ResizeObserver === 'function') {
      this._resizeObserver = new global.ResizeObserver(this._onResize);
      this._resizeObserver.observe(canvas);
    }
    if (typeof global.IntersectionObserver === 'function') {
      this._intersectionObserver = new global.IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.target === canvas) {
            self._intersecting = entry.isIntersecting;
            self._lastTimestamp = null;
          }
        });
      });
      this._intersectionObserver.observe(canvas);
    }

    this.resize();
  }

  NightwaveMeteorField.prototype._readColor = function (value, fallback) {
    if (typeof value !== 'string' || !value.trim()) return fallback.slice();
    if (global.CSS && typeof global.CSS.supports === 'function' && !global.CSS.supports('color', value)) {
      return fallback.slice();
    }
    if (!this._colorProbe) {
      this._colorProbe = global.document.createElement('canvas');
      this._colorProbe.width = 1;
      this._colorProbe.height = 1;
    }
    var probe = this._colorProbe.getContext('2d', { willReadFrequently: true });
    if (!probe) return fallback.slice();
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = rgba(fallback, 1);
    probe.fillStyle = value;
    probe.fillRect(0, 0, 1, 1);
    var pixel = probe.getImageData(0, 0, 1, 1).data;
    return pixel[3] ? [pixel[0], pixel[1], pixel[2]] : fallback.slice();
  };

  NightwaveMeteorField.prototype.setPalette = function (palette) {
    if (this._destroyed || !palette) return;
    var colors = Array.isArray(palette.color) ? palette.color : [];
    this._paletteFrom = copyPalette(this._palette);
    this._paletteTarget = {
      color: this._palette.color.map(function (fallback, index) {
        return this._readColor(colors[index], fallback);
      }, this),
      accent: this._readColor(palette.accent, this._palette.accent)
    };
    this._paletteProgress = 0;
  };

  NightwaveMeteorField.prototype.setActive = function (active) {
    if (this._destroyed) return;
    var next = !!active;
    if (next !== this._active) {
      this._active = next;
      // A resumed animation starts at the frozen positions, with zero elapsed time.
      this._lastTimestamp = null;
    }
  };

  NightwaveMeteorField.prototype.setInstrumental = function (instrumental) {
    if (!this._destroyed) this._instrumental = !!instrumental;
  };

  NightwaveMeteorField.prototype.setEnergy = function (energy) {
    if (!this._destroyed) this._energy = Number.isFinite(energy) ? clamp(energy, 0, 1) : 0;
  };

  NightwaveMeteorField.prototype.resize = function () {
    if (this._destroyed) return;
    // Layout is measured only here; draw() uses the cached dimensions.
    // CSS transforms on the opening player change its visual bounds, not the
    // canvas drawing coordinates. Measuring those bounds stretches every tail
    // once the player returns to full size.
    var width = Math.max(0, this.canvas.clientWidth);
    var height = Math.max(0, this.canvas.clientHeight);
    var maxPixels = this._mobile ? 1400000 : 2800000;
    var ratioCap = this._mobile ? 1.35 : 1.6;
    var ratio = Math.min(global.devicePixelRatio || 1, ratioCap);
    if (width && height) ratio = Math.min(ratio, Math.sqrt(maxPixels / (width * height)));
    var pixelWidth = Math.max(1, Math.floor(width * ratio));
    var pixelHeight = Math.max(1, Math.floor(height * ratio));

    if (width === this._width && height === this._height &&
      pixelWidth === this.canvas.width && pixelHeight === this.canvas.height) return;

    var oldWidth = this._width;
    var oldHeight = this._height;
    var preserve = this._hasPainted && oldWidth > 0 && oldHeight > 0 && width > 0 && height > 0;
    if (preserve) {
      if (!this._snapshot) this._snapshot = global.document.createElement('canvas');
      this._snapshot.width = this.canvas.width;
      this._snapshot.height = this.canvas.height;
      var snapshotContext = this._snapshot.getContext('2d');
      snapshotContext.drawImage(this.canvas, 0, 0);
    }

    this._width = width;
    this._height = height;
    this._pixelRatio = ratio;
    this.canvas.width = pixelWidth;
    this.canvas.height = pixelHeight;
    this.ctx.setTransform(width ? pixelWidth / width : 1, 0, 0, height ? pixelHeight / height : 1, 0, 0);
    if (oldWidth && oldHeight && width && height) {
      this._meteors.forEach(function (meteor) {
        meteor.x *= width / oldWidth;
        meteor.y *= height / oldHeight;
      });
    }
    // A resize preserves the paused image; it never advances the simulation.
    if (preserve) {
      this.ctx.drawImage(this._snapshot, 0, 0, width, height);
      this._snapshot.width = 1;
      this._snapshot.height = 1;
    } else {
      this._hasPainted = false;
    }
    this._lastTimestamp = null;
  };

  NightwaveMeteorField.prototype._targetCount = function () {
    var base = this._mobile ? 2 : clamp(Math.round(1 + this._width * this._height / 650000), 2, 4);
    return base + (this._instrumental ? (this._mobile ? 1 : Math.max(1, Math.round(base * 0.4))) : 0);
  };

  NightwaveMeteorField.prototype._newMeteor = function (initial) {
    var angle = random(0.43, 0.67);
    var fromTop = Math.random() > 0.43;
    return {
      x: initial ? random(0.08, 0.95) * this._width : (fromTop ? random(-0.1, 0.92) * this._width : -random(20, 90)),
      y: initial ? random(0.04, 0.88) * this._height : (fromTop ? -random(20, 100) : random(-0.08, 0.76) * this._height),
      dx: Math.cos(angle),
      dy: Math.sin(angle),
      angle: angle,
      length: this._mobile ? random(150, 260) : random(190, 350),
      speed: random(23, 40),
      brightness: random(0.5, 0.8),
      colorIndex: Math.floor(random(0, 3)),
      age: initial ? random(0.8, 2.5) : 0,
      alpha: initial ? 1 : 0,
      retiring: false,
      dustSeed: Math.random() * TAU,
      dustCount: Math.random() > 0.58 ? 2 : 1
    };
  };

  NightwaveMeteorField.prototype._syncCount = function () {
    var target = this._targetCount();
    for (var i = 0; i < this._meteors.length; i += 1) {
      this._meteors[i].retiring = i >= target;
    }
    var initial = !this._hasPainted;
    while (this._meteors.length < target) this._meteors.push(this._newMeteor(initial));
  };

  NightwaveMeteorField.prototype._update = function (dt) {
    this._displayEnergy += (this._energy - this._displayEnergy) * (1 - Math.exp(-dt * 2.8));
    if (this._paletteProgress < 1) {
      this._paletteProgress = Math.min(1, this._paletteProgress + dt / 2.2);
      var smooth = this._paletteProgress * this._paletteProgress * (3 - 2 * this._paletteProgress);
      this._palette.color = this._paletteFrom.color.map(function (color, index) {
        return mix(color, this._paletteTarget.color[index], smooth);
      }, this);
      this._palette.accent = mix(this._paletteFrom.accent, this._paletteTarget.accent, smooth);
    }

    for (var i = this._meteors.length - 1; i >= 0; i -= 1) {
      var meteor = this._meteors[i];
      meteor.age += dt;
      meteor.alpha = clamp(meteor.alpha + dt * (meteor.retiring ? -0.85 : 0.6), 0, 1);
      if (meteor.retiring && meteor.alpha === 0) {
        this._meteors.splice(i, 1);
        continue;
      }
      var speed = meteor.speed * (0.92 + this._displayEnergy * 0.22);
      meteor.x += meteor.dx * speed * dt;
      meteor.y += meteor.dy * speed * dt;
      if (meteor.x > this._width + meteor.dx * meteor.length + 25 ||
        meteor.y > this._height + meteor.dy * meteor.length + 25) {
        if (meteor.retiring) this._meteors.splice(i, 1);
        else this._meteors[i] = this._newMeteor(false);
      }
    }
  };

  NightwaveMeteorField.prototype._paintMeteor = function (meteor) {
    var ctx = this.ctx;
    var tailX = meteor.x - meteor.dx * meteor.length;
    var tailY = meteor.y - meteor.dy * meteor.length;
    var color = this._palette.color[meteor.colorIndex];
    var headColor = mix(color, this._palette.accent, 0.32);
    var gain = meteor.alpha * meteor.brightness * (0.72 + this._displayEnergy * 0.2);
    if (gain <= 0.001) return;

    // Three transparent strokes give the long tail a soft halo and fine core.
    var widths = [13, 5.2, 1.25];
    var intensities = [0.07, 0.2, 0.62];
    for (var layer = 0; layer < widths.length; layer += 1) {
      var alpha = gain * intensities[layer];
      var gradient = ctx.createLinearGradient(tailX, tailY, meteor.x, meteor.y);
      gradient.addColorStop(0, rgba(color, 0));
      gradient.addColorStop(0.25, rgba(color, alpha * 0.04));
      gradient.addColorStop(0.55, rgba(color, alpha * 0.18));
      gradient.addColorStop(0.8, rgba(color, alpha * 0.48));
      gradient.addColorStop(0.97, rgba(headColor, alpha));
      gradient.addColorStop(1, rgba(headColor, alpha * 0.66));
      ctx.strokeStyle = gradient;
      ctx.lineWidth = widths[layer];
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(meteor.x, meteor.y);
      ctx.stroke();
    }

    // Only one or two faint crumbs trail each head, without independent flicker.
    for (var dust = 0; dust < meteor.dustCount; dust += 1) {
      var phase = meteor.dustSeed + dust * 2.7;
      var distance = meteor.length * (0.28 + dust * 0.21 + Math.sin(phase + meteor.age * 0.18) * 0.025);
      var side = Math.sin(phase) * 2.5;
      ctx.fillStyle = rgba(color, gain * 0.13 * (1 - distance / meteor.length));
      ctx.beginPath();
      ctx.arc(meteor.x - meteor.dx * distance - meteor.dy * side,
        meteor.y - meteor.dy * distance + meteor.dx * side, dust ? 0.65 : 0.85, 0, TAU);
      ctx.fill();
    }

    var glow = ctx.createRadialGradient(meteor.x, meteor.y, 0, meteor.x, meteor.y, 7);
    glow.addColorStop(0, rgba(headColor, gain * 0.32));
    glow.addColorStop(0.3, rgba(headColor, gain * 0.13));
    glow.addColorStop(1, rgba(headColor, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(meteor.x, meteor.y, 7, 0, TAU);
    ctx.fill();
    ctx.save();
    ctx.translate(meteor.x, meteor.y);
    ctx.rotate(meteor.angle);
    ctx.fillStyle = rgba(mix(headColor, [255, 255, 255], 0.72), gain * 0.96);
    ctx.beginPath();
    ctx.ellipse(0, 0, 2.05, 0.92, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  };

  NightwaveMeteorField.prototype.draw = function (timestamp) {
    if (this._destroyed || !this._active || !this._pageVisible ||
      !this._intersecting || this._width <= 0 || this._height <= 0) return;
    var now = Number.isFinite(timestamp) ? timestamp : global.performance.now();
    var interval = 1000 / (this._mobile ? 30 : 40);
    if (this._lastTimestamp !== null && now < this._nextFrameTimestamp - 0.5) return;
    // Clamp gaps even if the host temporarily stops calling draw().
    var dt = this._lastTimestamp === null ? 0 : clamp((now - this._lastTimestamp) / 1000, 0, 0.08);
    // Keep an absolute deadline so a 60 Hz host averages 40 painted frames,
    // instead of rounding every 25 ms interval up to two host frames (30 Hz).
    if (this._lastTimestamp === null || this._nextFrameTimestamp < now - interval) {
      this._nextFrameTimestamp = now + interval;
    } else {
      this._nextFrameTimestamp += interval;
    }
    this._lastTimestamp = now;
    this._syncCount();
    this._update(dt);

    this.ctx.clearRect(0, 0, this._width, this._height);
    this.ctx.globalCompositeOperation = 'lighter';
    this.ctx.lineCap = 'round';
    for (var i = 0; i < this._meteors.length; i += 1) this._paintMeteor(this._meteors[i]);
    this.ctx.globalCompositeOperation = 'source-over';
    this._hasPainted = true;
    this._frameCount += 1;
  };

  NightwaveMeteorField.prototype.getStats = function () {
    return {
      active: this._active && !this._destroyed,
      frameCount: this._frameCount,
      meteorCount: this._meteors.length,
      visible: this._pageVisible && this._intersecting && this._width > 0 && this._height > 0,
      width: Math.round(this._width),
      height: Math.round(this._height),
      pixelRatio: this._pixelRatio,
      frameLimit: this._mobile ? 30 : 40
    };
  };

  NightwaveMeteorField.prototype.destroy = function () {
    if (this._destroyed) return;
    this._active = false;
    this._destroyed = true;
    this._lastTimestamp = null;
    global.removeEventListener('resize', this._onResize);
    global.document.removeEventListener('visibilitychange', this._onVisibility);
    if (this._mobileQuery) {
      if (typeof this._mobileQuery.removeEventListener === 'function') {
        this._mobileQuery.removeEventListener('change', this._onDeviceChange);
      } else if (typeof this._mobileQuery.removeListener === 'function') {
        this._mobileQuery.removeListener(this._onDeviceChange);
      }
    }
    if (this._resizeObserver) this._resizeObserver.disconnect();
    if (this._intersectionObserver) this._intersectionObserver.disconnect();
    this.ctx.clearRect(0, 0, this._width, this._height);
    this._meteors.length = 0;
    this._colorProbe = null;
    this._snapshot = null;
  };

  global.NightwaveMeteorField = NightwaveMeteorField;
})(window);
