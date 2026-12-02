// Vayo live spectator page: the pure parts (also unit tested from tests/liveTracking.test.mts).
// No network and no map here: what to show for a live_view() response.

const METERS_PER_MILE = 1609.344;
/** No update for this long while live: show "Last updated …" as a warning. */
export const STALE_MS = 45_000;

/** The key from the page address (#<64 hex>), or null. */
export function tokenFromHash(hash) {
  const m = /^#?(?:k=)?([0-9a-f]{64})$/.exec(String(hash || '').trim());
  return m ? m[1] : null;
}

/**
 * Adds newly fetched points [seq, seg, lat, lon] to the ones the page has, by number: a point
 * already shown is never added twice, and the route is always in recording order.
 */
export function mergePoints(have, incoming) {
  const bySeq = new Map(have.map((p) => [p[0], p]));
  for (const p of incoming || []) {
    if (Array.isArray(p) && p.length >= 4 && Number.isFinite(p[0]) && Number.isFinite(p[2]) && Number.isFinite(p[3])) bySeq.set(p[0], p);
  }
  return [...bySeq.values()].sort((a, b) => a[0] - b[0]);
}

/** The next point number to ask the server for. */
export const nextSeq = (points) => (points.length ? points[points.length - 1][0] + 1 : 0);

/** Points as lines: a new line starts after each pause or GPS gap (a new segment). */
export function segmentsOf(points) {
  const out = [];
  let cur = null;
  let seg = null;
  for (const p of points) {
    if (p[1] !== seg) {
      cur = [];
      out.push(cur);
      seg = p[1];
    }
    cur.push([p[2], p[3]]);
  }
  return out;
}

export function formatMiles(m) {
  return (Math.max(0, m || 0) / METERS_PER_MILE).toFixed(2);
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function formatPace(secPerMile) {
  if (!secPerMile || !Number.isFinite(secPerMile) || secPerMile <= 0 || secPerMile >= 3600) return '--:--';
  const s = Math.round(secPerMile);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "just now", "40 sec ago", "3 min ago", "1 hr 5 min ago". */
export function agoText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 15) return 'just now';
  if (s < 60) return `${s} sec ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} hr ${m % 60} min ago`;
}

/** The expected start in the viewer's own time zone ("Sat, Dec 5, 7:30 AM"). */
export function startText(ms, locale, timeZone) {
  if (!ms) return null;
  return new Date(ms).toLocaleString(locale || undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  });
}

/**
 * What the page shows for a live_view() response `r`, fetched when this browser's clock read
 * `fetchedAt`, shown at `clientNow`. Times use the server's clock (server_now) so a wrong clock
 * on the viewer's phone doesn't matter.
 */
export function viewModel(r, fetchedAt, clientNow, opts = {}) {
  if (!r || r.state === 'unavailable') {
    return { screen: 'unavailable', heading: 'This live link isn’t available', note: 'The runner stopped sharing, or the link expired.' };
  }
  const runner = r.runner || 'A Vayo athlete';
  if (r.state === 'waiting') {
    const when = startText(r.expected_start, opts.locale, opts.timeZone);
    return {
      screen: 'waiting',
      title: r.title || null,
      runner,
      heading: `Waiting for ${runner} to start`,
      note: when ? `Expected start: ${when} (your time)` : null,
    };
  }
  const since = Math.max(0, (r.server_now || 0) - (r.updated_at || r.server_now || 0)) + Math.max(0, clientNow - fetchedAt);
  const live = r.state === 'live';
  // The runner's own elapsed time at the last update, plus the time since (only while moving).
  // Stops counting once updates are late (stale), so a phone that lost signal never shows made-up time.
  const elapsed = (r.elapsed_ms || 0) + (live ? Math.min(since, STALE_MS) : 0);
  const stale = live && since > STALE_MS;
  return {
    screen: 'map',
    title: r.title || null,
    runner,
    badge: r.state === 'finished' ? 'Run Finished' : r.state === 'paused' ? 'Paused' : 'Live',
    state: r.state,
    distance: formatMiles(r.distance_m),
    time: formatDuration(elapsed),
    pace: formatPace(r.avg_pace_s),
    updated: r.updated_at ? `Last updated ${agoText(since)}` : 'Waiting for the first update',
    stale,
  };
}

// ---------- Map framing and smooth movement ----------

/** Closest the map zooms in when framing (street level: a very short route keeps its streets). */
export const MAX_FRAME_ZOOM = 17;
/** Zoom for a single point. */
export const POINT_ZOOM = 17;
/** A backlog longer than this (late join, long gap) is drawn at once instead of animated. */
export const CATCH_UP_JUMP = 40;

/**
 * How to frame the map the first time it shows a route: nothing yet ("Waiting for GPS"), one
 * point (center on it at street level), or the whole route so far (fit with padding, zoom capped).
 */
export function initialFrame(points) {
  if (!points.length) return { kind: 'none' };
  const last = points[points.length - 1];
  if (points.length === 1) return { kind: 'point', center: [last[2], last[3]], zoom: POINT_ZOOM };
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const p of points) {
    s = Math.min(s, p[2]); n = Math.max(n, p[2]);
    w = Math.min(w, p[3]); e = Math.max(e, p[3]);
  }
  if (n - s < 1e-6 && e - w < 1e-6) return { kind: 'point', center: [last[2], last[3]], zoom: POINT_ZOOM };
  return { kind: 'bounds', bounds: [[s, w], [n, e]], maxZoom: MAX_FRAME_ZOOM };
}

/**
 * How long to spend moving to each newly received point so the queue drains by the time the next
 * update arrives (points are drawn in order). Between 120 ms and 1.5 s per point.
 */
export function stepMs(queued, pollMs) {
  if (queued <= 0) return 0;
  return Math.max(120, Math.min(1500, Math.floor(pollMs / queued)));
}

/** A position part way (f from 0 to 1) between two route points. */
export function lerpPoint(a, b, f) {
  const t = Math.max(0, Math.min(1, f));
  return [a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}
