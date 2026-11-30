(function () {
  'use strict';

  var collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  var textSorts = {
    'title-asc': { field: 'title', direction: 1 },
    'title-desc': { field: 'title', direction: -1 },
    artist: { field: 'artist', direction: 1 },
    album: { field: 'album', direction: 1 }
  };

  function text(value) {
    if (value === null || value === undefined) return '';
    try { return String(value); }
    catch (_) { return ''; }
  }

  function field(track, name) {
    return track ? text(track[name]) : '';
  }

  function settings(options) {
    options = options || {};
    return {
      artist: text(options.artist),
      album: text(options.album),
      sort: text(options.sort) || 'default',
      query: text(options.query).trim().toLowerCase(),
      scope: ['favorites','recent'].includes(options.scope) ? options.scope : 'all',
      favorites: options.favorites instanceof Set ? options.favorites : new Set(Array.isArray(options.favorites) ? options.favorites : []),
      recent: Array.isArray(options.recent) ? options.recent : [],
      discovered: options.discovered && typeof options.discovered === 'object' ? options.discovered : {}
    };
  }

  function matchesQuery(track, query) {
    if (!query) return true;
    return ['title', 'artist', 'album'].some(function (name) {
      return field(track, name).toLowerCase().indexOf(query) !== -1;
    });
  }

  function matchesField(track, name, value) {
    // The complete original value is one option: Au/Ra is never split.
    return !value || field(track, name) === value;
  }

  function inScope(track, filters) {
    if (filters.scope === 'favorites') return filters.favorites.has(track.id);
    if (filters.scope === 'recent') return filters.recent.includes(track.id);
    return true;
  }

  // The first time this browser sees an ID in a successful network response.
  // It is not filesystem creation time and is intentionally local to this browser.
  var discoveryKey = 'nightwave-library-first-seen-v1', discoveryLimit = 10000;
  function readDiscovery() {
    try {
      var raw = JSON.parse(localStorage.getItem(discoveryKey) || '{}'), result = Object.create(null);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
      Object.keys(raw).slice(0, discoveryLimit).forEach(function (id) {
        if (id.length <= 200 && Number.isFinite(raw[id]) && raw[id] > 0) result[id] = raw[id];
      });
      return result;
    } catch (_) { return Object.create(null); }
  }
  function recordDiscovery(tracks, now) {
    var existing = readDiscovery(), result = Object.create(null), count = 0;
    var time = Number.isFinite(now) && now > 0 ? now : Date.now();
    (Array.isArray(tracks) ? tracks : []).forEach(function (track) {
      var id = track && track.id;
      if (typeof id !== 'string' || !id || id.length > 200 || Object.hasOwn(result, id) || count >= discoveryLimit) return;
      result[id] = existing[id] || time; count++;
    });
    Object.keys(existing).forEach(function (id) {
      if (count < discoveryLimit && !Object.hasOwn(result, id)) { result[id] = existing[id]; count++; }
    });
    try { localStorage.setItem(discoveryKey, JSON.stringify(result)); } catch (_) { /* Settings work for this session even if storage is unavailable. */ }
    return result;
  }

  function duration(track) {
    var value = track && track.duration;
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !value.trim()) return null;
    var seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  }

  function compareDuration(left, right, descending) {
    var leftDuration = duration(left);
    var rightDuration = duration(right);
    // Unknown values stay last in either direction. Reverse only known values.
    if (leftDuration === null) return rightDuration === null ? 0 : 1;
    if (rightDuration === null) return -1;
    return descending ? rightDuration - leftDuration : leftDuration - rightDuration;
  }

  function select(tracks, options) {
    if (!Array.isArray(tracks)) return [];
    var filters = settings(options);
    var entries = [];
    tracks.forEach(function (track, position) {
      if (inScope(track, filters) && matchesQuery(track, filters.query) &&
          matchesField(track, 'artist', filters.artist) &&
          matchesField(track, 'album', filters.album)) {
        entries.push({ track: track, position: position });
      }
    });
    var textSort = Object.prototype.hasOwnProperty.call(textSorts, filters.sort) ?
      textSorts[filters.sort] : null;
    var isDurationSort = filters.sort === 'duration-asc' || filters.sort === 'duration-desc';
    var specialSort = ['favorites','recent','added'].includes(filters.sort);
    var recentRank = new Map(filters.recent.map(function (id, index) { return [id, index]; }));
    if (textSort || isDurationSort || specialSort) {
      entries.sort(function (left, right) {
        var result = textSort ?
          collator.compare(field(left.track, textSort.field), field(right.track, textSort.field)) * textSort.direction :
          isDurationSort ? compareDuration(left.track, right.track, filters.sort === 'duration-desc') :
          filters.sort === 'favorites' ? Number(filters.favorites.has(right.track.id)) - Number(filters.favorites.has(left.track.id)) :
          filters.sort === 'recent' ? (recentRank.has(left.track.id) ? recentRank.get(left.track.id) : Infinity) - (recentRank.has(right.track.id) ? recentRank.get(right.track.id) : Infinity) :
          (Number(filters.discovered[right.track.id]) || 0) - (Number(filters.discovered[left.track.id]) || 0);
        // Original input position is the tie-breaker; track.index is untouched.
        return result || left.position - right.position;
      });
    }
    return entries.map(function (entry) { return entry.track; });
  }

  function addFacet(counts, value) {
    // Empty metadata cannot be a distinct selectable filter ('' means all).
    if (!value) return;
    counts.set(value, (counts.get(value) || 0) + 1);
  }

  function facetList(counts) {
    var entries = [];
    counts.forEach(function (count, value) {
      entries.push({ value: value, count: count, position: entries.length });
    });
    entries.sort(function (left, right) {
      return collator.compare(left.value, right.value) || left.position - right.position;
    });
    return entries.map(function (entry) { return { value: entry.value, count: entry.count }; });
  }

  function facets(tracks, options) {
    var filters = settings(options);
    var artists = new Map();
    var albums = new Map();
    if (Array.isArray(tracks)) {
      tracks.forEach(function (track) {
        if (!inScope(track, filters) || !matchesQuery(track, filters.query)) return;
        if (matchesField(track, 'album', filters.album)) addFacet(artists, field(track, 'artist'));
        if (matchesField(track, 'artist', filters.artist)) addFacet(albums, field(track, 'album'));
      });
    }
    return { artists: facetList(artists), albums: facetList(albums) };
  }

  window.NightwaveLibraryTools = Object.freeze({ select: select, facets: facets, readDiscovery: readDiscovery, recordDiscovery: recordDiscovery });
}());
