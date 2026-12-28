import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatGoogleAuthError, getAuthClientFromEnvOrFile } from './google-auth.mjs';
import {
  deleteOrMoveUploadedDriveFile,
  downloadDriveFile,
  getDriveClient,
  getDriveFolders,
  getNextScheduleSlot,
  listPendingDriveVideos,
  readDriveHistory,
  saveDriveHistory,
} from './drive-queue.mjs';
import { generateGlobalShortsSeo } from './gemini-seo.mjs';
import { uploadScheduledShort } from './youtube-upload.mjs';

const execFileAsync = promisify(execFile);
const logoPath = path.join(process.cwd(), 'logo', 'logo.png');

async function applyLogoWatermark(inputPath, outputPath) {
  if (!fs.existsSync(logoPath)) return inputPath;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-i',
        logoPath,
        '-filter_complex',
        '[1:v]scale=110:-1,format=rgba,colorchannelmixer=aa=0.88[wm];[0:v][wm]overlay=W-w-28:28',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-c:a',
        'copy',
        outputPath,
      ],
      { timeout: 120000 }
    );
    return fs.existsSync(outputPath) ? outputPath : inputPath;
  } catch (err) {
    console.warn('Logo watermark skipped (ffmpeg unavailable or failed):', err.message);
    return inputPath;
  }
}

const batchSize = Math.max(1, Number(process.env.BATCH_SIZE || 5));
const videosPerDay = Math.max(1, Number(process.env.VIDEOS_PER_DAY || 5));

let auth;
let drive;
let queueFolderId;
let uploadedFolderId;
let historyFileId;
let history;
let pending;

try {
  auth = getAuthClientFromEnvOrFile();
  drive = getDriveClient(auth);
  ({ queueFolderId, uploadedFolderId } = await getDriveFolders(drive));
  ({ fileId: historyFileId, entries: history } = await readDriveHistory(drive, uploadedFolderId));
  pending = await listPendingDriveVideos(drive, queueFolderId, batchSize);
} catch (err) {
  console.error('Initialization failed:', formatGoogleAuthError(err));
  process.exit(1);
}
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
  const brandedFile = path.join(os.tmpdir(), `short_${item.id}_${Date.now()}_logo.mp4`);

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

    const uploadPath = await applyLogoWatermark(tmpFile, brandedFile);
    if (uploadPath === brandedFile) {
      console.log(`[${index}] Applied channel logo watermark.`);
    }

    console.log(`[${index}] Uploading to YouTube scheduled for ${scheduledFor}: ${seo.title}`);
    const uploaded = await uploadScheduledShort(auth, {
      filePath: uploadPath,
      seo,
      publishAt: scheduledFor,
    });

    const driveResult = await deleteOrMoveUploadedDriveFile(
      drive,
      item.id,
      item.parentId,
      uploadedFolderId,
      item.folderTopic,
      folderCache
    );
    console.log(`[${index}] Drive cleanup: ${driveResult}`);

    const record = {
      index,
      fileName: item.name,
      folderTopic: item.folderTopic,
      driveFileId: item.id,
      title: uploaded.title,
      youtubeUrl: uploaded.url,
      scheduledFor,
      languages: uploaded.languages,
      geminiTokens: seo.usageTokens || 0,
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
    if (fs.existsSync(brandedFile)) {
      fs.unlinkSync(brandedFile);
    }
  }
}

console.log('\nBatch summary:', JSON.stringify({ scheduledCount: results.length, totalLogged: history.length }, null, 2));
