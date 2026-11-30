(function () {
  'use strict';

  var SAMPLE_SIZE = 40;
  var LOAD_TIMEOUT = 6000;
  var MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  var URL_CACHE_LIMIT = 48;
  var PIXEL_CACHE_LIMIT = 32;
  var urlCache = new Map();
  var pixelCache = new Map();
  var DEFAULT_PALETTE = {
    color: ['rgb(34, 40, 48)', 'rgb(23, 28, 35)', 'rgb(47, 54, 63)'],
    accent: 'rgb(195, 204, 215)'
  };

  function clonePalette(palette) {
    return { color: palette.color.slice(0, 3), accent: palette.accent };
  }

  function validColor(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 160) return false;
    return !window.CSS || typeof window.CSS.supports !== 'function' ||
      window.CSS.supports('color', value);
  }

  function getFallback(palette) {
    try {
      if (palette && Array.isArray(palette.color) && palette.color.length >= 3 &&
          palette.color.slice(0, 3).every(validColor) && validColor(palette.accent)) {
        return clonePalette(palette);
      }
    } catch (_) { /* Invalid caller-provided values must not interrupt playback. */ }
    return clonePalette(DEFAULT_PALETTE);
  }

  function sameOriginURL(value) {
    try {
      if (typeof value !== 'string' || !value.trim()) return null;
      var url = new URL(value, document.baseURI || window.location.href);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
          url.origin !== window.location.origin || url.username || url.password) return null;
      url.hash = '';
      return url.href;
    } catch (_) {
      return null;
    }
  }

  function cacheGet(cache, key) {
    if (!cache.has(key)) return undefined;
    var value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }

  function cacheSet(cache, key, value, limit) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) cache.delete(cache.keys().next().value);
  }

  // Fetching with redirects disabled keeps the request itself on this origin.
  // The temporary blob URL is released on success, error and timeout alike.
  function loadPixels(url) {
    return new Promise(function (resolve) {
      var controller = new AbortController();
      var image = null;
      var objectURL = null;
      var finished = false;
      var timer = setTimeout(function () { finish(null); }, LOAD_TIMEOUT);

      function finish(pixels) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        controller.abort();
        if (image) {
          image.onload = null;
          image.onerror = null;
          image.removeAttribute('src');
        }
        if (objectURL) URL.revokeObjectURL(objectURL);
        resolve(pixels);
      }

      Promise.resolve().then(function () {
        if (finished) return null;
        return fetch(url, {
          mode: 'same-origin',
          credentials: 'same-origin',
          redirect: 'error',
          signal: controller.signal
        });
      }).then(function (response) {
        if (finished) return null;
        if (!response) throw new Error('Image request unavailable');
        if (!response.ok) throw new Error('Image request failed');
        var declaredSize = Number(response.headers.get('content-length'));
        if (declaredSize > MAX_IMAGE_BYTES) throw new Error('Image is too large');
        return response.blob();
      }).then(function (blob) {
        if (finished || !blob) return;
        if (!blob.size || blob.size > MAX_IMAGE_BYTES) throw new Error('Invalid image size');
        objectURL = URL.createObjectURL(blob);
        image = new Image();
        image.decoding = 'async';
        image.onload = function () {
          if (finished) return;
          try {
            if (!image.naturalWidth || !image.naturalHeight) return finish(null);
            var canvas = document.createElement('canvas');
            canvas.width = SAMPLE_SIZE;
            canvas.height = SAMPLE_SIZE;
            var context = canvas.getContext('2d', { willReadFrequently: true });
            if (!context) return finish(null);
            context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
            var pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
            canvas.width = 0;
            canvas.height = 0;
            finish(pixels);
          } catch (_) {
            finish(null);
          }
        };
        image.onerror = function () { finish(null); };
        image.src = objectURL;
      }).catch(function () { finish(null); });
    });
  }

  function linear(value) {
    value /= 255;
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  }

  function toLab(rgb) {
    var r = linear(rgb[0]);
    var g = linear(rgb[1]);
    var b = linear(rgb[2]);
    var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    var m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    var s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  function fromLab(lightness, a, b) {
    var l = Math.pow(lightness + 0.3963377774 * a + 0.2158037573 * b, 3);
    var m = Math.pow(lightness - 0.1055613458 * a - 0.0638541728 * b, 3);
    var s = Math.pow(lightness - 0.0894841775 * a - 1.2914855480 * b, 3);
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ];
  }

  function encode(value) {
    value = Math.max(0, Math.min(1, value));
    return Math.round(255 * (value <= 0.0031308 ? 12.92 * value :
      1.055 * Math.pow(value, 1 / 2.4) - 0.055));
  }

  // Change lightness in OKLCH, preserving the sampled hue. Reduce chroma only
  // when necessary to keep the requested shade inside the displayable gamut.
  function tone(lab, lightness, chroma) {
    var sourceChroma = Math.hypot(lab[1], lab[2]);
    var directionA = sourceChroma ? lab[1] / sourceChroma : 0;
    var directionB = sourceChroma ? lab[2] / sourceChroma : 0;
    var low = 0;
    var high = chroma;
    var rgb = fromLab(lightness, directionA * high, directionB * high);
    function inGamut(channels) {
      return channels.every(function (channel) { return channel >= 0 && channel <= 1; });
    }
    if (!inGamut(rgb)) {
      for (var step = 0; step < 15; step++) {
        var middle = (low + high) / 2;
        var candidate = fromLab(lightness, directionA * middle, directionB * middle);
        if (inGamut(candidate)) low = middle;
        else high = middle;
      }
      rgb = fromLab(lightness, directionA * low, directionB * low);
    }
    return 'rgb(' + rgb.map(encode).join(', ') + ')';
  }

  function distance(left, right) {
    var l = left[0] - right[0];
    var a = left[1] - right[1];
    var b = left[2] - right[2];
    return l * l * 0.45 + a * a + b * b;
  }

  function collectSamples(pixels) {
    var bins = new Map();
    var totalWeight = 0;
    var lightnessSum = 0;
    for (var offset = 0; offset < pixels.length; offset += 4) {
      var alpha = pixels[offset + 3] / 255;
      if (alpha < 0.35) continue;
      var r = pixels[offset];
      var g = pixels[offset + 1];
      var b = pixels[offset + 2];
      var key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      var bin = bins.get(key);
      if (!bin) {
        bin = { weight: 0, rgb: [0, 0, 0] };
        bins.set(key, bin);
      }
      bin.weight += alpha;
      bin.rgb[0] += r * alpha;
      bin.rgb[1] += g * alpha;
      bin.rgb[2] += b * alpha;
      totalWeight += alpha;
    }
    var colorful = [];
    var colorWeight = 0;
    var clearColorWeight = 0;
    bins.forEach(function (bin) {
      bin.rgb = bin.rgb.map(function (value) { return value / bin.weight; });
      bin.lab = toLab(bin.rgb);
      bin.chroma = Math.hypot(bin.lab[1], bin.lab[2]);
      lightnessSum += bin.lab[0] * bin.weight;
      var high = Math.max.apply(null, bin.rgb);
      var low = Math.min.apply(null, bin.rgb);
      var saturation = high ? (high - low) / high : 0;
      if (bin.chroma >= 0.027 && saturation >= 0.14 && high - low >= 12 && high >= 20) {
        colorful.push(bin);
        colorWeight += bin.weight;
        if (bin.chroma >= 0.045 && high - low >= 20) clearColorWeight += bin.weight;
      }
    });
    return {
      points: colorful,
      total: totalWeight,
      colored: colorWeight,
      clear: clearColorWeight,
      meanLightness: totalWeight ? lightnessSum / totalWeight : 0.5
    };
  }

  function clusterColors(points) {
    var count = Math.min(6, points.length);
    var ranked = points.slice().sort(function (left, right) {
      return right.weight * (0.75 + right.chroma) - left.weight * (0.75 + left.chroma);
    });
    var centers = [ranked[0].lab.slice()];
    while (centers.length < count) {
      var chosen = null;
      var best = -1;
      points.forEach(function (point) {
        var nearest = Infinity;
        centers.forEach(function (center) { nearest = Math.min(nearest, distance(point.lab, center)); });
        var score = nearest * Math.sqrt(point.weight);
        if (score > best) { best = score; chosen = point; }
      });
      if (!chosen || best < 0.00005) break;
      centers.push(chosen.lab.slice());
    }
    var groups;
    for (var iteration = 0; iteration < 9; iteration++) {
      groups = centers.map(function () { return { weight: 0, lab: [0, 0, 0] }; });
      points.forEach(function (point) {
        var index = 0;
        var nearest = Infinity;
        centers.forEach(function (center, candidateIndex) {
          var delta = distance(point.lab, center);
          if (delta < nearest) { nearest = delta; index = candidateIndex; }
        });
        var group = groups[index];
        group.weight += point.weight;
        for (var channel = 0; channel < 3; channel++) group.lab[channel] += point.lab[channel] * point.weight;
      });
      groups.forEach(function (group, index) {
        if (!group.weight) return;
        group.lab = group.lab.map(function (value) { return value / group.weight; });
        centers[index] = group.lab.slice();
      });
    }
    return groups.filter(function (group) { return group.weight > 0; }).map(function (group) {
      group.chroma = Math.hypot(group.lab[1], group.lab[2]);
      return group;
    }).sort(function (left, right) {
      return right.weight * (0.75 + right.chroma) - left.weight * (0.75 + left.chroma);
    });
  }

  function selectCompanion(groups, primary, excluded) {
    var chosen = primary;
    var best = 0;
    groups.forEach(function (group) {
      if (group === primary || group === excluded || group.weight < primary.weight * 0.025) return;
      var delta = Math.sqrt(distance(group.lab, primary.lab));
      var score = Math.sqrt(group.weight) * Math.min(0.35, delta);
      if (score > best && delta > 0.035) { best = score; chosen = group; }
    });
    return chosen;
  }

  function extractPalette(pixels) {
    // An exact pixel key avoids hash collisions; 32 entries cap its memory use.
    var pixelKey = String.fromCharCode.apply(null, pixels);
    var cached = cacheGet(pixelCache, pixelKey);
    if (cached) return cached;
    var sample = collectSamples(pixels);
    if (sample.total < 8) return null;
    var palette;
    var hasColor = sample.points.length > 0 &&
      (sample.colored >= sample.total * 0.04 ||
       (sample.colored >= sample.total * 0.008 && sample.clear >= sample.total * 0.006));
    if (!hasColor) {
      var neutral = [0, 0, 0];
      palette = {
        color: [
          tone(neutral, 0.29 + sample.meanLightness * 0.035, 0),
          tone(neutral, 0.235 + sample.meanLightness * 0.025, 0),
          tone(neutral, 0.35 + sample.meanLightness * 0.035, 0)
        ],
        accent: tone(neutral, 0.79 + sample.meanLightness * 0.025, 0)
      };
    } else {
      var groups = clusterColors(sample.points);
      var primary = groups[0];
      var secondary = selectCompanion(groups, primary, null);
      var tertiary = selectCompanion(groups, primary, secondary);
      palette = {
        color: [
          tone(primary.lab, 0.36, primary.chroma * 1.05),
          tone(secondary.lab, 0.31, secondary.chroma * 0.95),
          tone(tertiary.lab, 0.40, tertiary.chroma * 0.92)
        ],
        accent: tone(primary.lab, 0.82, Math.max(0.075, Math.min(0.16, primary.chroma * 0.90)))
      };
    }
    cacheSet(pixelCache, pixelKey, palette, PIXEL_CACHE_LIMIT);
    return palette;
  }

  function read(value, fallbackPalette) {
    var fallback = getFallback(fallbackPalette);
    var url = sameOriginURL(value);
    if (!url) return Promise.resolve(fallback);
    var pending = cacheGet(urlCache, url);
    if (!pending) {
      pending = loadPixels(url).then(function (pixels) {
        try { return pixels ? extractPalette(pixels) : null; }
        catch (_) { return null; }
      }).catch(function () { return null; });
      cacheSet(urlCache, url, pending, URL_CACHE_LIMIT);
      pending.then(function (palette) {
        // Failed loads may be retried, and never cache one caller's fallback.
        if (!palette && urlCache.get(url) === pending) urlCache.delete(url);
      });
    }
    return pending.then(function (palette) { return palette ? clonePalette(palette) : fallback; });
  }

  window.NightwaveAlbumColors = Object.freeze({ read: read });
}());
