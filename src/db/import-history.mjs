import { pathToFileURL } from 'node:url';
import { getAuthClientFromEnvOrFile } from '../google-auth.mjs';
import { getDriveClient, getDriveFolders, readDriveHistory } from '../drive-queue.mjs';
import { closePool, getPool, isDatabaseConfigured, logActivity } from './client.mjs';
import { runMigrations } from './migrate.mjs';

function extractVideoId(youtubeUrl) {
  if (!youtubeUrl) return null;
  const match = String(youtubeUrl).match(/\/shorts\/([a-zA-Z0-9_-]{6,})|[?&]v=([a-zA-Z0-9_-]{6,})/);
  return match ? match[1] || match[2] : null;
}

export async function importDriveHistoryToDb(entries) {
  if (!isDatabaseConfigured()) {
    throw new Error('DATABASE_URL is required to import history.');
  }
  await runMigrations();
  const pool = getPool();
  let imported = 0;

  for (const item of entries) {
    const driveFileId = item.driveFileId || `legacy_${item.index}_${item.fileName || 'video'}`;
    const ytId = extractVideoId(item.youtubeUrl);

    const videoRes = await pool.query(
      `INSERT INTO videos (
         drive_file_id, file_name, relative_path, video_type, topic, processing_status, quality_score
       ) VALUES ($1, $2, $3, 'short', $4, 'published', 80)
       ON CONFLICT (drive_file_id) DO UPDATE SET
         topic = COALESCE(videos.topic, EXCLUDED.topic),
         processing_status = 'published',
         updated_at = NOW()
       RETURNING id`,
      [driveFileId, item.fileName || `video_${item.index}.mp4`, item.folderTopic || null, item.folderTopic || null]
    );
    const videoId = videoRes.rows[0].id;

    await pool.query(
      `INSERT INTO video_metadata (
         video_id, language, title, provider, tokens_used, approval_status, generation_version
       ) VALUES ($1, 'en', $2, 'imported', $3, 'approved', 1)
       ON CONFLICT (video_id, language, generation_version) DO NOTHING`,
      [videoId, item.title || item.fileName || `Video #${item.index}`, Number(item.geminiTokens || 0)]
    );

    const idempotencyKey = `import_${driveFileId}_${ytId || item.index}`;
    await pool.query(
      `INSERT INTO publishing_queue (
         video_id, scheduled_at, published_at, publishing_status, youtube_video_id, youtube_url, upload_progress, idempotency_key
       ) VALUES ($1, $2, $3, 'scheduled', $4, $5, 100, $6)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        videoId,
        item.scheduledFor || item.uploadedAt || null,
        item.uploadedAt || null,
        ytId,
        item.youtubeUrl || null,
        idempotencyKey,
      ]
    );
    imported += 1;
  }

  await logActivity('import_history', 'system', 'upload-history.json', { count: imported });
  return imported;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const auth = getAuthClientFromEnvOrFile();
    const drive = getDriveClient(auth);
    const { uploadedFolderId } = await getDriveFolders(drive);
    const { entries } = await readDriveHistory(drive, uploadedFolderId);
    const count = await importDriveHistoryToDb(entries);
    console.log(`Imported ${count} history record(s) into Supabase PostgreSQL.`);
  } finally {
    await closePool();
  }
}
