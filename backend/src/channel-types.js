// Physical v1 kinds remain compatible with existing data and foreign keys.
export const CHANNEL_EXTRAS_SELECT = 'x.type AS channel_type,x.owner_id AS group_owner_id,COALESCE(x.auth_revision,0) AS direct_auth_revision';
export function normalizeChannel(row) {
  if (!row) return row;
  return { ...row, storage_kind: row.storage_kind || row.kind, kind: row.channel_type || row.kind };
}
export function isDirectChannel(channel) { return channel.kind === 'dm' || channel.kind === 'group' || channel.storage_kind === 'dm'; }
