import { fail } from './common.js';

// Deployment administrators are configured by the app owner on the Worker.
// Community ownership and editable profile fields never grant this capability.
export function isAppAdmin(env, user) {
  const uid = typeof user === 'string' ? user : user?.uid;
  if (typeof uid !== 'string' || !uid || typeof env.APP_ADMIN_UIDS !== 'string') return false;
  return env.APP_ADMIN_UIDS.split(',').some(value => value.trim() === uid);
}

export function requireAppAdmin(env, user) {
  if (!isAppAdmin(env, user)) fail(403, 'app_admin_required', 'Only an app administrator can view service usage.');
}

export function statusForViewer(env, user, status) {
  if (!status || isAppAdmin(env, user)) return status;
  // Allowlist the public connection state. Usage counters, limits, reset times,
  // provider error strings and future telemetry fields remain private.
  return { mode: status.mode === 'firestore' ? 'firestore' : 'backup', reason: 'Chat is connected.' };
}
