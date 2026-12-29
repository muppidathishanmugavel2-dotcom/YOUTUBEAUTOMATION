import { isDatabaseConfigured, query } from './client.mjs';

// Safe caps below Supabase Free limits (500 MB Postgres DB, 5 GB egress/storage)
export const SAFE_DB_LIMIT_BYTES = 450 * 1024 * 1024; // 450 MB
export const SAFE_STORAGE_LIMIT_BYTES = 4.5 * 1024 * 1024 * 1024; // 4.5 GB

export async function getDatabaseStorageStatus() {
  if (!isDatabaseConfigured()) {
    return { configured: false, dbBytes: 0, dbMb: 0, limitMb: 450, usagePct: 0, safe: true };
  }
  const res = await query('SELECT pg_database_size(current_database())::bigint AS size_bytes');
  const dbBytes = Number(res.rows[0]?.size_bytes || 0);
  const dbMb = Number((dbBytes / (1024 * 1024)).toFixed(2));
  const limitMb = Math.round(SAFE_DB_LIMIT_BYTES / (1024 * 1024));
  const usagePct = Number(((dbBytes / SAFE_DB_LIMIT_BYTES) * 100).toFixed(2));
  return {
    configured: true,
    dbBytes,
    dbMb,
    limitMb,
    storageCapGb: 4.5,
    usagePct,
    safe: dbBytes < SAFE_DB_LIMIT_BYTES,
  };
}

export async function enforceSafeStorageLimit() {
  const status = await getDatabaseStorageStatus();
  if (!status.configured) return { ...status, pruned: false };

  // Prune old logs/trends if DB exceeds 85% of the 450 MB safe cap
  if (status.dbBytes >= SAFE_DB_LIMIT_BYTES * 0.85) {
    await query(`DELETE FROM activity_logs WHERE created_at < NOW() - INTERVAL '30 days'`);
    await query(`DELETE FROM topic_trends WHERE collected_at < NOW() - INTERVAL '30 days'`);
    const after = await getDatabaseStorageStatus();
    return { ...after, pruned: true };
  }

  return { ...status, pruned: false };
}
