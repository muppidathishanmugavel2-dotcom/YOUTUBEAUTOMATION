import pg from 'pg';

const { Pool } = pg;

let pool = null;

function resolveConnectionString() {
  return (
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.POSTGRES_PRISMA_URL?.trim() ||
    ''
  );
}

export function isDatabaseConfigured() {
  return Boolean(resolveConnectionString());
}

export function getPool() {
  const connectionString = resolveConnectionString();
  if (!connectionString) {
    throw new Error('DATABASE_URL (or POSTGRES_URL) environment variable is not set.');
  }
  if (!pool) {
    const isLocal = /localhost|127\.0\.0\.1/i.test(connectionString);
    pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}

export async function query(text, params = []) {
  const p = getPool();
  return p.query(text, params);
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export async function logActivity(action, entityType = null, entityId = null, details = {}) {
  if (!isDatabaseConfigured()) return;
  try {
    await query(
      'INSERT INTO activity_logs (action, entity_type, entity_id, details) VALUES ($1, $2, $3, $4::jsonb)',
      [action, entityType, entityId ? String(entityId) : null, JSON.stringify(details)]
    );
  } catch {
    // Never break main workflow if activity logging fails
  }
}

export async function getSetting(key, fallback = null) {
  if (!isDatabaseConfigured()) return fallback;
  try {
    const res = await query('SELECT setting_value FROM application_settings WHERE setting_key = $1', [key]);
    return res.rows[0]?.setting_value ?? fallback;
  } catch {
    return fallback;
  }
}

export async function setSetting(key, value) {
  await query(
    `INSERT INTO application_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}
