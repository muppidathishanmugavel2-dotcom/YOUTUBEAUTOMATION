import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAuthClientFromEnvOrFile } from './google-auth.mjs';
import {
  downloadDriveFile,
  getDriveClient,
  getDriveFolders,
  getNextScheduleSlot,
  listPendingDriveVideos,
  moveDriveFileToUploaded,
  readDriveHistory,
  saveDriveHistory,
} from './drive-queue.mjs';
import { generateGlobalShortsSeo } from './gemini-seo.mjs';
import { uploadScheduledShort } from './youtube-upload.mjs';

const batchSize = Math.max(1, Number(process.env.BATCH_SIZE || 5));
const videosPerDay = Math.max(1, Number(process.env.VIDEOS_PER_DAY || 5));

const auth = getAuthClientFromEnvOrFile();
const drive = getDriveClient(auth);
const { queueFolderId, uploadedFolderId } = await getDriveFolders(drive);
const { fileId: initialHistoryId, entries: history } = await readDriveHistory(drive, uploadedFolderId);
let historyFileId = initialHistoryId;

const pending = await listPendingDriveVideos(drive, queueFolderId, batchSize);
console.log(
  JSON.stringify({
    queueFolderId,
    uploadedFolderId,
    batchTarget: batchSize,
    videosPerDay,
    foundPending: pending.length,
    alreadyLogged: history.length,
  })
);

if (pending.length === 0) {
  console.log('No pending videos in Google Drive queue. Nothing to upload.');
  process.exit(0);
}

const folderCache = new Map();
const results = [];

for (const item of pending) {
  const index = history.length + 1;
  const scheduledFor = getNextScheduleSlot(history, videosPerDay, true);
  const tmpFile = path.join(os.tmpdir(), `short_${item.id}_${Date.now()}.mp4`);

  try {
    console.log(`\n[${index}] Downloading from Drive: ${item.relativePath}`);
    await downloadDriveFile(drive, item.id, tmpFile);

    console.log(`[${index}] Generating global SEO + 8-language translations via Gemini...`);
    const seo = await generateGlobalShortsSeo({
      filePath: tmpFile,
      mimeType: item.mimeType,
      fileName: item.name,
      folderTopic: item.folderTopic,
      index,
    });

    console.log(`[${index}] Uploading to YouTube scheduled for ${scheduledFor}: ${seo.title}`);
    const uploaded = await uploadScheduledShort(auth, {
      filePath: tmpFile,
      seo,
      publishAt: scheduledFor,
    });

    await moveDriveFileToUploaded(
      drive,
      item.id,
      item.parentId,
      uploadedFolderId,
      item.folderTopic,
      folderCache
    );

    const record = {
      index,
      fileName: item.name,
      folderTopic: item.folderTopic,
      driveFileId: item.id,
      title: uploaded.title,
      youtubeUrl: uploaded.url,
      scheduledFor,
      languages: uploaded.languages,
      uploadedAt: new Date().toISOString(),
    };
    history.push(record);
    historyFileId = await saveDriveHistory(drive, uploadedFolderId, historyFileId, history);
    results.push(record);
    console.log(`[${index}] Scheduled OK -> ${uploaded.url}`);
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`[${index}] Upload error for ${item.name}: ${msg}`);
    if (/quotaExceeded|uploadLimitExceeded|rateLimitExceeded/i.test(msg)) {
      console.log('Hit YouTube daily upload/quota limit. Stopping cleanly until tomorrow.');
      break;
    }
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
}

console.log('\nBatch summary:', JSON.stringify({ scheduledCount: results.length, totalLogged: history.length }, null, 2));
