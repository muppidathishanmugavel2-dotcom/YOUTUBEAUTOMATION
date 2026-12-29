import crypto from 'node:crypto';
import fs from 'node:fs';
import { getDriveClient, getDriveFolders } from '../drive-queue.mjs';
import { isDatabaseConfigured, logActivity, query } from '../db/client.mjs';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm|avi)$/i;

export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function listFolderWithMeta(drive, folderId) {
  const items = [];
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType, size, parents, modifiedTime, md5Checksum)',
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    if (res.data.files) items.push(...res.data.files);
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return items;
}

export async function syncDriveLibrary(auth, { maxFiles = 500 } = {}) {
  const drive = getDriveClient(auth);
  const { queueFolderId } = await getDriveFolders(drive);
  const dbEnabled = isDatabaseConfigured();

  if (dbEnabled) {
    await query(
      `INSERT INTO drive_sources (drive_folder_id, folder_name, recursive_scan, sync_status)
       VALUES ($1, 'YouTube Shorts Queue', TRUE, 'syncing')
       ON CONFLICT (drive_folder_id) DO UPDATE SET sync_status = 'syncing', updated_at = NOW()`,
      [queueFolderId]
    );
  }

  const discovered = [];
  async function walk(folderId, prefix) {
    if (discovered.length >= maxFiles) return;
    const children = await listFolderWithMeta(drive, folderId);
    const subfolders = [];
    for (const item of children) {
      if (item.mimeType === FOLDER_MIME) {
        const lower = item.name.toLowerCase();
        if (lower === 'uploaded' || lower === 'youtube shorts uploaded') continue;
        subfolders.push(item);
      } else if (item.mimeType?.startsWith('video/') || VIDEO_EXT_RE.test(item.name)) {
        discovered.push({
          driveFileId: item.id,
          driveParentId: folderId,
          fileName: item.name,
          relativePath: prefix ? `${prefix}/${item.name}` : item.name,
          topic: prefix || 'General Shorts',
          mimeType: item.mimeType || 'video/mp4',
          fileSize: Number(item.size || 0),
          modifiedTime: item.modifiedTime || null,
          checksum: item.md5Checksum || null,
        });
        if (discovered.length >= maxFiles) return;
      }
    }
    for (const sub of subfolders) {
      if (discovered.length >= maxFiles) return;
      await walk(sub.id, prefix ? `${prefix}/${sub.name}` : sub.name);
    }
  }

  await walk(queueFolderId, '');

  let inserted = 0;
  let duplicates = 0;

  if (dbEnabled) {
    for (const file of discovered) {
      let isDuplicate = false;
      let duplicateOfId = null;

      if (file.checksum) {
        const dupRes = await query(
          `SELECT id FROM videos WHERE sha256_hash = $1 AND drive_file_id <> $2 LIMIT 1`,
          [file.checksum, file.driveFileId]
        );
        if (dupRes.rows[0]) {
          isDuplicate = true;
          duplicateOfId = dupRes.rows[0].id;
        }
      }

      const res = await query(
        `INSERT INTO videos (
           drive_file_id, drive_parent_id, file_name, relative_path, mime_type, file_size,
           drive_modified_time, sha256_hash, topic, is_duplicate, duplicate_of_video_id, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (drive_file_id) DO UPDATE SET
           file_name = EXCLUDED.file_name,
           relative_path = EXCLUDED.relative_path,
           file_size = EXCLUDED.file_size,
           drive_modified_time = EXCLUDED.drive_modified_time,
           updated_at = NOW()
         RETURNING (xmax = 0) AS is_new`,
        [
          file.driveFileId,
          file.driveParentId,
          file.fileName,
          file.relativePath,
          file.mimeType,
          file.fileSize,
          file.modifiedTime,
          file.checksum,
          file.topic,
          isDuplicate,
          duplicateOfId,
          isDuplicate ? 'duplicate' : 'discovered',
        ]
      );
      if (res.rows[0]?.is_new) inserted += 1;
      if (isDuplicate) duplicates += 1;
    }

    let startPageToken = null;
    try {
      const tokenRes = await drive.changes.getStartPageToken({ supportsAllDrives: true });
      startPageToken = tokenRes.data.startPageToken || null;
    } catch {
      // Optional incremental token
    }

    await query(
      `UPDATE drive_sources
       SET sync_status = 'idle', last_sync_at = NOW(), page_token = COALESCE($2, page_token), updated_at = NOW()
       WHERE drive_folder_id = $1`,
      [queueFolderId, startPageToken]
    );
    await logActivity('drive_sync', 'drive_sources', queueFolderId, {
      scanned: discovered.length,
      inserted,
      duplicates,
    });
  }

  return { queueFolderId, scanned: discovered.length, inserted, duplicates, files: discovered };
}
