import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  uploadClipToDriveQueue,
} from './drive-queue.mjs';
import { generateGlobalShortsSeo } from './gemini-seo.mjs';
import {
  applyLogoWatermark,
  generateBrandedThumbnail,
  splitLongVideoIntoShorts,
  swapRoyaltyFreeAudio,
} from './video-processor.mjs';
import { assignVideoToTopicPlaylist, setVideoThumbnail, uploadScheduledShort } from './youtube-upload.mjs';

const logoPath = path.join(process.cwd(), 'logo', 'logo.png');
const musicDir = path.join(process.cwd(), 'music');
const audioSwapFolders = (process.env.AUDIO_SWAP_FOLDERS || '184')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const dryRun = process.env.DRY_RUN === 'true';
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
  pending = await listPendingDriveVideos(drive, queueFolderId, batchSize, true);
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
const playlistCache = new Map();
const results = [];
let quotaHit = false;

for (const item of pending) {
  if (results.length >= batchSize || quotaHit) break;

  const stamp = `${item.id}_${Date.now()}`;
  const tmpFile = path.join(os.tmpdir(), `short_${stamp}.mp4`);
  const clipDir = path.join(os.tmpdir(), `clips_${stamp}`);
  const tempFilesToClean = [tmpFile];

  try {
    console.log(`\nDownloading from Drive: ${item.relativePath}`);
    await downloadDriveFile(drive, item.id, tmpFile);

    let clips = null;
    try {
      clips = await splitLongVideoIntoShorts(tmpFile, clipDir, item.name);
      if (clips) {
        console.log(`Long video (>60s) split into ${clips.length} Shorts clips.`);
      }
    } catch (splitErr) {
      console.warn(`Video split skipped for ${item.name}:`, splitErr.message);
    }

    const workItems = clips || [{ filePath: tmpFile, name: item.name }];
    let uploadedAllFromItem = true;
    let nextClipIdx = 0;

    for (let c = 0; c < workItems.length; c += 1) {
      if (results.length >= batchSize || quotaHit) {
        uploadedAllFromItem = false;
        nextClipIdx = c;
        break;
      }

      const clip = workItems[c];
      const index = history.length + 1;
      const scheduledFor = getNextScheduleSlot(history, videosPerDay, true);
      const audioSwappedFile = path.join(os.tmpdir(), `swapped_${stamp}_${c}.mp4`);
      const brandedFile = path.join(os.tmpdir(), `branded_${stamp}_${c}.mp4`);
      const thumbFile = path.join(os.tmpdir(), `thumb_${stamp}_${c}.jpg`);
      tempFilesToClean.push(audioSwappedFile, brandedFile, thumbFile);

      try {
        console.log(`[${index}] Generating global SEO + 8-language translations via Gemini (${clip.name})...`);
        const seo = await generateGlobalShortsSeo({
          filePath: clip.filePath,
          mimeType: 'video/mp4',
          fileName: clip.name,
          folderTopic: item.folderTopic,
          index,
        });

        let workingClipPath = clip.filePath;
        const shouldSwapAudio = audioSwapFolders.some((f) =>
          String(item.folderTopic || '').toLowerCase().includes(f)
        );
        if (shouldSwapAudio) {
          const swapped = await swapRoyaltyFreeAudio(workingClipPath, audioSwappedFile, musicDir);
          if (swapped) {
            workingClipPath = swapped.filePath;
            console.log(`[${index}] Replaced copyrighted audio with royalty-free track (${swapped.track}).`);
          }
        }

        const uploadPath = await applyLogoWatermark(workingClipPath, brandedFile, logoPath);
        if (uploadPath === brandedFile) {
          console.log(`[${index}] Applied channel logo watermark.`);
        }

        if (dryRun) {
          console.log(`[${index}] DRY_RUN=true -> Skipping live YouTube upload for "${seo.title}"`);
          results.push({ index, fileName: clip.name, title: seo.title, scheduledFor, dryRun: true });
          continue;
        }

        console.log(`[${index}] Uploading to YouTube scheduled for ${scheduledFor}: ${seo.title}`);
        const uploaded = await uploadScheduledShort(auth, {
          filePath: uploadPath,
          seo,
          publishAt: scheduledFor,
          index,
        });

        const generatedThumb = await generateBrandedThumbnail(uploadPath, thumbFile, logoPath);
        if (generatedThumb && (await setVideoThumbnail(auth, uploaded.videoId, generatedThumb))) {
          console.log(`[${index}] Uploaded custom branded thumbnail.`);
        }

        const playlistInfo = await assignVideoToTopicPlaylist(
          auth,
          uploaded.videoId,
          item.folderTopic,
          playlistCache
        );
        if (playlistInfo) {
          console.log(`[${index}] Added to playlist: ${playlistInfo.title}`);
        }

        const record = {
          index,
          fileName: clip.name,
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
        console.error(`[${index}] Upload error for ${clip.name}: ${msg}`);
        uploadedAllFromItem = false;
        nextClipIdx = c;
        if (/quotaExceeded|uploadLimitExceeded|rateLimitExceeded/i.test(msg)) {
          console.log('Hit YouTube daily upload/quota limit. Stopping cleanly until tomorrow.');
          quotaHit = true;
        }
        break;
      }
    }

    // If a long video was split and remaining clips couldn't be uploaded in this batch,
    // save the remaining clips back into the Drive queue folder before deleting the original long video.
    if (clips && !uploadedAllFromItem && nextClipIdx < workItems.length) {
      let savedAllRemaining = true;
      for (let r = nextClipIdx; r < workItems.length; r += 1) {
        try {
          await uploadClipToDriveQueue(drive, item.parentId, workItems[r].filePath, workItems[r].name);
          console.log(`Queued remaining clip in Drive: ${workItems[r].name}`);
        } catch (qErr) {
          savedAllRemaining = false;
          console.error(`Failed to save remaining clip ${workItems[r].name} to Drive:`, qErr.message);
        }
      }
      if (savedAllRemaining) {
        const driveResult = await deleteOrMoveUploadedDriveFile(
          drive,
          item.id,
          item.parentId,
          uploadedFolderId,
          item.folderTopic,
          folderCache
        );
        console.log(`Original long video Drive cleanup: ${driveResult}`);
      }
    } else if (uploadedAllFromItem) {
      const driveResult = await deleteOrMoveUploadedDriveFile(
        drive,
        item.id,
        item.parentId,
        uploadedFolderId,
        item.folderTopic,
        folderCache
      );
      console.log(`Drive cleanup: ${driveResult}`);
    }
  } finally {
    for (const f of tempFilesToClean) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    if (fs.existsSync(clipDir)) {
      fs.rmSync(clipDir, { recursive: true, force: true });
    }
  }
}

console.log('\nBatch summary:', JSON.stringify({ scheduledCount: results.length, totalLogged: history.length }, null, 2));
