/* Shared, dependency-free run data handling. GPS coordinates are deliberately discarded. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RunningData = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MILE = 1609.344;
  const MAX_GAP = 10;
  const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const seconds = value => finite(String(value ?? '').replace(/s$/, ''));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const xmlText = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  function tag(xml, name) {
    const match = xml.match(new RegExp('<(?:[\\w.-]+:)?' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + name + '\\s*>', 'i'));
    return match ? xmlText(match[1].trim()) : null;
  }
  function validTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  function summary(point) {
    const exercise = point.exercise;
    const resource = point.name || point.dataPointName || '';
    const id = resource.split('/').pop();
    if (!exercise || !/^\d+$/.test(id) || !/RUNNING|TREADMILL/.test(exercise.exerciseType || '')) return null;
    const start = validTime(exercise.interval?.startTime), end = validTime(exercise.interval?.endTime);
    if (start === null || end === null || end <= start) return null;
    const m = exercise.metricsSummary || {};
    const offset = seconds(exercise.interval.startUtcOffset) || 0;
    return {
      id, source: 'google', name: String(exercise.displayName || 'Run').slice(0, 180),
      startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
      civilDate: new Date(start + offset * 1000).toISOString().slice(0, 10), utcOffset: offset,
      elapsed: (end - start) / 1000, active: seconds(exercise.activeDuration) ?? (end - start) / 1000,
      distance: finite(m.distanceMillimeters) === null ? null : Number(m.distanceMillimeters) / 1000,
      averagePace: finite(m.averagePaceSecondsPerMeter) === null ? null : Number(m.averagePaceSecondsPerMeter) * MILE,
      averageHr: finite(m.averageHeartRateBeatsPerMinute),
      climb: finite(m.elevationGainMillimeters) === null ? null : Number(m.elevationGainMillimeters) / 1000,
      version: String(exercise.updateTime || exercise.createTime || exercise.interval.endTime),
      hasGps: Boolean(exercise.exerciseMetadata?.hasGps)
    };
  }
  function parseTcx(xml, meta = {}) {
    if (typeof xml !== 'string' || xml.length > 12 * 1024 * 1024) throw new Error('Choose a TCX file smaller than 12 MB.');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('TCX files containing document type or entity declarations are not supported.');
    if (!/<(?:[\w.-]+:)?TrainingCenterDatabase\b/i.test(xml) || !/<\/(?:[\w.-]+:)?TrainingCenterDatabase\s*>\s*$/.test(xml.trim())) throw new Error('This file is not a complete TCX export. Save only the XML response body.');
    const raw = [];
    const pattern = /<(?:[\w.-]+:)?Trackpoint(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Trackpoint\s*>/gi;
    let match;
    while ((match = pattern.exec(xml))) {
      const time = validTime(tag(match[1], 'Time'));
      if (time === null) continue;
      const hr = finite(tag(tag(match[1], 'HeartRateBpm') || '', 'Value'));
      const alt = finite(tag(match[1], 'AltitudeMeters'));
      const distance = finite(tag(match[1], 'DistanceMeters'));
      raw.push({ time, hr: hr !== null && hr > 0 && hr < 300 ? hr : null,
        alt: alt !== null && Math.abs(alt) < 20000 ? alt : null,
        distance: distance !== null && distance >= 0 ? distance : null });
      if (raw.length > 100000) throw new Error('This export has too many trackpoints.');
    }
    if (!raw.length) throw new Error('This TCX export contains no usable timestamped trackpoints.');
    raw.sort((a, b) => a.time - b.time);
    const activity = /<(?:[\w.-]+:)?Activity\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?Activity\s*>/i.exec(xml);
    const inferredStart = activity ? validTime(tag(activity[1], 'Id')) : null;
    const start = validTime(meta.startTime) ?? inferredStart ?? raw[0].time;
    const end = validTime(meta.endTime) ?? raw[raw.length - 1].time;
    if (end <= start || end - start > 48 * 3600000) throw new Error('The run has an invalid time range.');
    const stride = Math.max(1, Math.ceil(raw.length / 20000));
    const samples = [];
    let last = -1;
    raw.forEach((p, i) => {
      if (p.time < start || p.time > end || p.time === last) return;
      last = p.time;
      if (i % stride && i !== raw.length - 1) return;
      samples.push({ t: (p.time - start) / 1000, hr: p.hr, alt: p.alt, d: p.distance });
    });
    if (!samples.length) throw new Error('The export does not match the selected run.');
    const distances = samples.filter(p => p.d !== null);
    const hrs = samples.filter(p => p.hr !== null);
    const distance = distances.length > 1 ? distances.at(-1).d - distances[0].d : null;
    const elapsed = (end - start) / 1000;
    const name = tag(xml, 'Name');
    let lapSeconds = 0, hasLapDuration = false;
    const laps = /<(?:[\w.-]+:)?Lap(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Lap\s*>/gi;
    while ((match = laps.exec(xml))) {
      const duration = finite(tag(match[1], 'TotalTimeSeconds'));
      if (duration !== null && duration >= 0) { lapSeconds += duration; hasLapDuration = true; }
    }
    return {
      ...meta, id: meta.id || 'tcx-' + start, source: meta.source || 'import',
      name: meta.name || (name && !/[<>]/.test(name) ? name.slice(0, 180) : 'Imported run'),
      startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(), elapsed,
      active: meta.active ?? (hasLapDuration ? lapSeconds : elapsed),
      distance: meta.distance ?? (distance >= 0 ? distance : null),
      averageHr: meta.averageHr ?? (hrs.length ? hrs.reduce((sum, p) => sum + p.hr, 0) / hrs.length : null),
      averagePace: meta.averagePace ?? (distance > 0 ? elapsed / distance * MILE : null),
      // An ascent summary cannot be recovered reliably by summing altitude noise.
      climb: meta.climb ?? null, samples,
      detailStatus: 'ready', detailMessage: '', sampleStride: stride
    };
  }
  function fieldPoints(samples, key) {
    return samples.filter(p => finite(p[key]) !== null).map(p => [p.t, Number(p[key])]);
  }
  function at(points, time, maxGap = MAX_GAP) {
    if (!points.length || time < points[0][0] || time > points.at(-1)[0]) return null;
    let lo = 0, hi = points.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (points[m][0] === time) return points[m][1];
      if (points[m][0] < time) lo = m + 1; else hi = m - 1;
    }
    const a = points[hi], b = points[lo];
    if (!a || !b || b[0] - a[0] > maxGap) return null;
    return a[1] + (b[1] - a[1]) * (time - a[0]) / (b[0] - a[0]);
  }
  function prepare(run) {
    const samples = Array.isArray(run.samples) ? run.samples : [];
    const hr = fieldPoints(samples, 'hr'), alt = fieldPoints(samples, 'alt'), distance = fieldPoints(samples, 'd');
    const baseAlt = alt.length ? alt[0][1] : null;
    function read(time) {
      const t = clamp(time, 0, run.elapsed);
      let speed = null;
      if (distance.length > 1 && t >= distance[0][0] && t <= distance.at(-1)[0]) {
        const left = Math.max(distance[0][0], t - 7.5), right = Math.min(distance.at(-1)[0], t + 7.5);
        const a = at(distance, left), b = at(distance, right);
        // Do not bridge long gaps or distance counter resets inside the smoothing window.
        const validWindow = !distance.some((p, i) => i && p[0] > left && distance[i - 1][0] < right && (p[0] - distance[i - 1][0] > MAX_GAP || p[1] < distance[i - 1][1]));
        if (a !== null && b !== null && right - left >= 2 && b >= a && validWindow) speed = (b - a) / (right - left);
      }
      const elevation = at(alt, t);
      return { t, hr: at(hr, t), elevation: elevation === null || baseAlt === null ? null : (elevation - baseAlt) / .3048,
        distance: at(distance, t), pace: speed === null ? null : speed <= 0 ? Infinity : MILE / speed };
    }
    // Bounded plotting work, while the slider can inspect any individual second.
    const step = Math.max(1, Math.ceil(run.elapsed / 1800));
    const series = [];
    for (let t = 0; t < run.elapsed; t += step) series.push(read(t));
    series.push(read(run.elapsed));
    return { read, series, hasHr: hr.length > 0, hasElevation: alt.length > 0, hasDistance: distance.length > 1 };
  }
  function formatTime(seconds) {
    const value = Math.max(0, Math.round(seconds || 0));
    return value >= 3600 ? `${Math.floor(value / 3600)}:${String(Math.floor(value % 3600 / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}` : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  }
  const formatPace = value => value === Infinity ? 'Stopped' : value === null || !Number.isFinite(value) ? '—' : `${Math.floor(Math.round(value) / 60)}:${String(Math.round(value) % 60).padStart(2, '0')}`;
  return { MILE, summary, parseTcx, prepare, at, formatTime, formatPace, validTime };
});
