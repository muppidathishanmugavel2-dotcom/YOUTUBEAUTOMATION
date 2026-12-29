import { getSetting, isDatabaseConfigured, query } from '../db/client.mjs';

export const DEFAULT_SCHEDULE_CONFIG = {
  videos_per_day: 5,
  timezone: 'Asia/Kolkata',
  slots: ['09:15', '12:30', '16:05', '19:45', '22:30'],
  paused: false,
  shorts_ratio: 0.8,
};

export async function getScheduleConfig() {
  const saved = await getSetting('publishing_schedule', null);
  return { ...DEFAULT_SCHEDULE_CONFIG, ...(saved || {}) };
}

export function selectDiverseBatch(candidates, batchSize = 5) {
  if (!Array.isArray(candidates) || candidates.length <= 1) {
    return (candidates || []).slice(0, batchSize);
  }

  // Group by topic/category so we avoid 5 identical-topic videos on the same day
  const byTopic = new Map();
  for (const item of candidates) {
    const key = String(item.topic || item.category || 'General').toLowerCase();
    const list = byTopic.get(key) || [];
    list.push(item);
    byTopic.set(key, list);
  }

  const buckets = Array.from(byTopic.values()).map((list) =>
    list.sort((a, b) => Number(b.quality_score || 0) - Number(a.quality_score || 0))
  );

  const selected = [];
  let added = true;
  while (added && selected.length < batchSize) {
    added = false;
    for (const bucket of buckets) {
      if (bucket.length > 0 && selected.length < batchSize) {
        selected.push(bucket.shift());
        added = true;
      }
    }
  }
  return selected;
}

export async function checkIdempotentUpload(driveFileId) {
  if (!isDatabaseConfigured() || !driveFileId) return false;
  const res = await query(
    `SELECT pq.id FROM publishing_queue pq
     JOIN videos v ON v.id = pq.video_id
     WHERE v.drive_file_id = $1 AND pq.publishing_status IN ('scheduled', 'published')
     LIMIT 1`,
    [driveFileId]
  );
  return Boolean(res.rows[0]);
}
