import { fail, integerSetting } from './common.js';
const PACIFIC = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
export function pacificDay(now = Date.now()) {
  const parts = Object.fromEntries(PACIFIC.formatToParts(new Date(now)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export function utcDay(now = Date.now()) { return new Date(now).toISOString().slice(0, 10); }
export function nextPacificReset(now = Date.now()) {
  const today = pacificDay(now); let lo = now; let hi = now + 27 * 3600000;
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (pacificDay(mid) === today) lo = mid; else hi = mid; }
  return hi;
}
export function quotaLimits(env) {
  return { reads: integerSetting(env, 'FIRESTORE_READ_LIMIT', 40000, 0, 45000), writes: integerSetting(env, 'FIRESTORE_WRITE_LIMIT', 15000, 0, 18000) };
}
// The reservation and limit check are ONE SQLite statement. Concurrent callers
// cannot both spend the final unit. Errors are never refunded: conservative use.
export async function reserveUsage(db, scope, period, cost, limits, now = Date.now()) {
  const r = cost.requests || 0, d = cost.reads || 0, w = cost.writes || 0;
  const maxR = limits.requests ?? 1000000000, maxD = limits.reads ?? 1000000000, maxW = limits.writes ?? 1000000000;
  const stopAtEither = limits.stopAtEither ? 1 : 0;
  return db.prepare(`INSERT INTO daily_usage(scope,period,requests,reads,writes)
    SELECT ?,?,?,?,? WHERE ? <= ? AND ? <= ? AND ? <= ? AND (?=0 OR (? > 0 AND ? > 0))
    ON CONFLICT(scope,period) DO UPDATE SET
      requests=daily_usage.requests+excluded.requests,
      reads=daily_usage.reads+excluded.reads, writes=daily_usage.writes+excluded.writes
    WHERE daily_usage.requests+excluded.requests <= ?
      AND daily_usage.reads+excluded.reads <= ?
      AND daily_usage.writes+excluded.writes <= ? AND daily_usage.blocked_until <= ?
      AND (?=0 OR (daily_usage.reads < ? AND daily_usage.writes < ?))
    RETURNING *`).bind(scope, period, r, d, w, r, maxR, d, maxD, w, maxW, stopAtEither, maxD, maxW, maxR, maxD, maxW, now, stopAtEither, maxD, maxW).first();
}
export function routeReservation(method, path) {
  path = path.replace(/\/$/, '');
  // Deliberately reserve a bounded worst-case page, even for unchanged polls.
  // These are application safety reservations, not provider billing counters.
  // Indexed aggregate reaction counts keep a page below 240 count/own rows each.
  // Tenor searches also update bounded account/app counters and failure state.
  if (method === 'GET' && path === '/v1/gifs/tenor') return { reads: 100, writes: 32 };
  if (method === 'GET' && /^\/v1\/uploads\//.test(path)) return { reads: 2200, writes: 16 };
  if (method === 'GET' && /^\/v1\/artwork\//.test(path)) return { reads: 2200, writes: 16 };
  if (method === 'POST' && /\/uploads$/.test(path)) return { reads: 5000, writes: 160 };
  if (method === 'POST' && /\/artwork\/(?:avatar|banner|icon)$/.test(path)) return { reads: 5000, writes: 200 };
  if (method === 'GET' && path === '/v1/bootstrap') return { reads: 16000, writes: 16 };
  // A single selected-server presence read covers up to twenty voice channels.
  // It reads bounded memberships/roles/overrides once; DO sockets and
  // media do not consume Firestore reads or per-channel D1 polls.
  if (method === 'GET' && /^\/v1\/servers\/[^/]+\/voice-presence$/.test(path)) return { reads: 1800, writes: 16 };
  if (method === 'GET' && /^\/v1\/servers\//.test(path)) return { reads: 3000, writes: 16 };
  if (method === 'GET' && path === '/v1/friends') return { reads: 800, writes: 16 };
  if (method === 'GET' && (path === '/v1/blocks' || /^\/v1\/groups\//.test(path))) return { reads: 400, writes: 16 };
  if (method === 'GET' && /^\/v1\/channels\//.test(path)) return { reads: 1800, writes: 16 };
  if (method === 'GET') return { reads: 100, writes: 16 };
  // Voice leases recheck channel authorization; media and signaling never use D1.
  if (method === 'POST' && /\/voice-ticket$/.test(path)) return { reads: 1800, writes: 16 };
  // A lease permits one bounded retry when a concurrent mute changes audio access.
  if (method === 'POST' && /\/voice-lease$/.test(path)) return { reads: 3600, writes: 16 };
  if (method === 'POST' && /^\/v1\/minecraft\/queue-(?:ticket|lease|leave)$/.test(path)) return { reads: 1200, writes: 16 };
  if (path === '/v1/servers') return { reads: 1000, writes: 80 };
  if (/^\/v1\/groups(?:\/|$)/.test(path)) return { reads: 2500, writes: 80 };
  if (/^\/v1\/friends(?:\/|$)/.test(path)) return { reads: 800, writes: 24 };
  if (path === '/v1/profile') return { reads: 3000, writes: 100 };
  if (path === '/v1/register') return { reads: 100, writes: 24 };
  if (method === 'PATCH' && /^\/v1\/servers\/[^/]+$/.test(path)) return { reads: 4000, writes: 160 };
  // Deleting one role can cascade to 100 members and 20 channel overrides.
  if (method === 'DELETE' && /^\/v1\/servers\/[^/]+\/roles\//.test(path)) return { reads: 2500, writes: 800 };
  if (/\/(?:roles|permissions)(?:\/|$)/.test(path)) return { reads: 1800, writes: 240 };
  if (/\/(?:moderate|bans)(?:\/|$)/.test(path)) return { reads: 1800, writes: 160 };
  return { reads: 1800, writes: 80 };
}
export async function limitApi(env, uid, method, path, now = Date.now()) {
  // Reject a fast sender before charging the shared accepted-request budget.
  // Denied requests still have the provider's ordinary Worker/D1 overhead.
  const minute = Math.floor(now / 60000);
  const rate = await env.DB.prepare(`INSERT INTO user_limits(uid,api_window,api_count) VALUES(?,?,1)
    ON CONFLICT(uid) DO UPDATE SET api_window=excluded.api_window,
    api_count=CASE WHEN user_limits.api_window=excluded.api_window THEN user_limits.api_count+1 ELSE 1 END
    WHERE user_limits.api_window != excluded.api_window OR user_limits.api_count < 60 RETURNING api_count`)
    .bind(uid, minute).first();
  if (!rate) fail(429, 'rate_limited', 'Please slow down. You can make 60 requests per minute.', Math.max(1, Math.ceil(((minute + 1) * 60000 - now) / 1000)));
  const cost = routeReservation(method, path);
  const global = await reserveUsage(env.DB, 'app', utcDay(now), { requests: 1, ...cost }, {
    requests: integerSetting(env, 'MAX_API_REQUESTS_PER_DAY', 20000, 1, 20000),
    reads: integerSetting(env, 'D1_READ_RESERVE_LIMIT', 4000000, 1, 4000000),
    writes: integerSetting(env, 'D1_WRITE_RESERVE_LIMIT', 80000, 1, 80000)
  }, now);
  const untilTomorrow = Math.max(1, Math.ceil((Date.parse(`${utcDay(now)}T00:00:00Z`) + 86400000 - now) / 1000));
  if (!global) fail(503, 'daily_safety_limit', 'GambCord has reached its daily safety budget. Your saved messages are safe; try again after the UTC reset.', untilTomorrow);
}
export async function limitSend(env, uid, now = Date.now()) {
  const minute = Math.floor(now / 60000), day = utcDay(now);
  const row = await env.DB.prepare(`UPDATE user_limits SET
    send_window=?, send_count=CASE WHEN send_window=? THEN send_count+1 ELSE 1 END,
    send_day=?, send_day_count=CASE WHEN send_day=? THEN send_day_count+1 ELSE 1 END,
    last_send_at=? WHERE uid=? AND last_send_at <= ?
    AND (send_window != ? OR send_count < 10)
    AND (send_day != ? OR send_day_count < 150) RETURNING uid`)
    .bind(minute, minute, day, day, now, uid, now - 2000, minute, day).first();
  if (!row) {
    const current = await env.DB.prepare('SELECT * FROM user_limits WHERE uid=?').bind(uid).first();
    const seconds = current?.send_day === day && current.send_day_count >= 150
      ? Math.ceil((Date.parse(`${day}T00:00:00Z`) + 86400000 - now) / 1000)
      : current?.send_window === minute && current.send_count >= 10
        ? Math.ceil(((minute + 1) * 60000 - now) / 1000) : 2;
    fail(429, 'message_rate_limited', 'Sending, editing, deleting, and reactions share a limit of one action every 2 seconds, 10 per minute, and 150 per UTC day.', Math.max(1, seconds));
  }
}
export async function reserveFirestore(env, cost, now = Date.now()) {
  return reserveUsage(env.DB, 'firestore', pacificDay(now), cost, { ...quotaLimits(env), stopAtEither: true }, now);
}
export async function tripFirestore(env, reason, seconds, now = Date.now()) {
  const until = seconds === 'day' ? nextPacificReset(now) : now + seconds * 1000;
  await env.DB.prepare(`INSERT INTO daily_usage(scope,period,blocked_until,reason) VALUES('firestore',?,?,?)
    ON CONFLICT(scope,period) DO UPDATE SET blocked_until=MAX(daily_usage.blocked_until,excluded.blocked_until),reason=excluded.reason`)
    .bind(pacificDay(now), until, reason).run();
}
export async function backendStatus(env, override = {}, now = Date.now()) {
  const usage = await env.DB.prepare("SELECT * FROM daily_usage WHERE scope='firestore' AND period=?").bind(pacificDay(now)).first();
  const app = await env.DB.prepare("SELECT * FROM daily_usage WHERE scope='app' AND period=?").bind(utcDay(now)).first();
  const limits = quotaLimits(env);
  const configured = env.FIRESTORE_ENABLED !== 'false' && Boolean(env.FIREBASE_SERVICE_ACCOUNT);
  const blocked = (usage?.blocked_until || 0) > now;
  const exhausted = (usage?.reads || 0) >= limits.reads || (usage?.writes || 0) >= limits.writes;
  const mode = !configured || blocked || exhausted ? 'backup' : 'firestore';
  return {
    mode, reason: !configured ? 'Firebase snapshots are not configured; the durable backup is active.'
      : blocked ? usage.reason : exhausted ? 'The Firebase safety budget is reached; the durable backup is active.'
      : 'Firebase is available. Messages are also saved in the durable backup.',
    readsReserved: usage?.reads || 0, writesReserved: usage?.writes || 0,
    readLimit: limits.reads, writeLimit: limits.writes, resetsAt: nextPacificReset(now),
    apiRequests: app?.requests || 0,
    apiRequestLimit: integerSetting(env, 'MAX_API_REQUESTS_PER_DAY', 20000, 1, 20000),
    d1ReadsReserved: app?.reads || 0, d1WritesReserved: app?.writes || 0,
    ...override
  };
}
