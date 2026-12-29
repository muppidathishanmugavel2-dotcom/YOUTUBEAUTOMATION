import { google } from 'googleapis';
import { formatGoogleAuthError, getAuthClientFromEnvOrFile } from './google-auth.mjs';
import { getDriveClient, getDriveFolders, readDriveHistory, saveDriveHistory } from './drive-queue.mjs';
import { generateBatchTextShortsSeo, generateTextShortsSeo } from './gemini-seo.mjs';
import { appendSafetyDisclaimer, pickUploadLocation } from './youtube-upload.mjs';

const FALLBACK_TITLE_RE =
  /Moment #\d+|#1to100|Truth Will Change Your Perspective|Before You Give Up|99% People Miss This|Habit That Changes Everything|Stop Scrolling & Hear This/i;

function extractVideoId(youtubeUrl) {
  if (!youtubeUrl) return null;
  const match = String(youtubeUrl).match(/\/shorts\/([a-zA-Z0-9_-]{6,})|[?&]v=([a-zA-Z0-9_-]{6,})/);
  return match ? match[1] || match[2] : null;
}

const fixAll = process.env.FIX_ALL === 'true';

let auth;
let drive;
let uploadedFolderId;
let historyFileId;
let history;

try {
  auth = getAuthClientFromEnvOrFile();
  drive = getDriveClient(auth);
  ({ uploadedFolderId } = await getDriveFolders(drive));
  ({ fileId: historyFileId, entries: history } = await readDriveHistory(drive, uploadedFolderId));
} catch (err) {
  console.error('Initialization failed:', formatGoogleAuthError(err));
  process.exit(1);
}

const youtube = google.youtube({ version: 'v3', auth });
const targets = history.filter((entry) => {
  if (!extractVideoId(entry.youtubeUrl)) return false;
  return fixAll || FALLBACK_TITLE_RE.test(entry.title || '');
});

console.log(`Found ${targets.length} video(s) to re-optimize out of ${history.length} total.`);
if (targets.length === 0) {
  process.exit(0);
}

const avoidTitles = history.map((e) => e.title).filter((t) => t && !FALLBACK_TITLE_RE.test(t));
let updatedCount = 0;
const BATCH_SIZE = 10;

for (let i = 0; i < targets.length; i += BATCH_SIZE) {
  const batch = targets.slice(i, i + BATCH_SIZE);
  let batchSeoMap = new Map();
  try {
    console.log(`Generating SEO batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} videos)...`);
    batchSeoMap = await generateBatchTextShortsSeo(batch, avoidTitles);
  } catch (err) {
    console.warn(`Batch SEO generation failed (${err.message}); falling back to single requests.`);
  }

  for (const entry of batch) {
    const videoId = extractVideoId(entry.youtubeUrl);
    try {
      const existingRes = await youtube.videos.list({
        part: ['snippet'],
        id: [videoId],
      });
      const currentVideo = existingRes.data.items?.[0];
      if (!currentVideo) {
        console.warn(`[${entry.index}] Video ${videoId} not found on YouTube; skipping.`);
        continue;
      }

      const seo =
        batchSeoMap.get(Number(entry.index)) ||
        (await generateTextShortsSeo({
          fileName: entry.fileName,
          folderTopic: entry.folderTopic,
          index: entry.index,
          avoidTitles,
        }));

      const hasLocalizations = seo.localizations && Object.keys(seo.localizations).length > 0;
      const loc = pickUploadLocation(entry.index);
      const parts = ['snippet', 'recordingDetails'];
      if (hasLocalizations) parts.push('localizations');

      const requestBody = {
        id: videoId,
        snippet: {
          ...currentVideo.snippet,
          title: seo.title.slice(0, 100),
          description: appendSafetyDisclaimer(seo.description),
          tags: (seo.tags || ['shorts']).slice(0, 15),
          categoryId: String(seo.category || currentVideo.snippet?.categoryId || '22'),
          defaultLanguage: seo.defaultLanguage || 'en',
          defaultAudioLanguage: seo.defaultLanguage || 'en',
        },
        recordingDetails: {
          locationDescription: loc.label,
          ...(loc.latitude != null && loc.longitude != null
            ? { location: { latitude: loc.latitude, longitude: loc.longitude } }
            : {}),
        },
      };
      if (hasLocalizations) {
        requestBody.localizations = seo.localizations;
      }

      await youtube.videos.update({ part: parts, requestBody });

      entry.title = requestBody.snippet.title;
      entry.languages = hasLocalizations ? Object.keys(seo.localizations) : entry.languages || [];
      avoidTitles.push(entry.title);
      updatedCount += 1;
      console.log(`[${entry.index}] Updated ${videoId} -> ${entry.title}`);
    } catch (err) {
      const msg = err?.message || String(err);
      console.error(`[${entry.index}] Failed to update ${videoId}: ${msg}`);
      if (/quotaExceeded|rateLimitExceeded/i.test(msg)) {
        console.log('Hit YouTube API quota limit; stopping cleanly.');
        i = targets.length;
        break;
      }
    }
  }

  historyFileId = await saveDriveHistory(drive, uploadedFolderId, historyFileId, history);
}

console.log(`Done! Updated ${updatedCount} video(s) on YouTube and in Drive upload-history.json.`);
if (targets.length > 0 && updatedCount === 0) {
  console.error('No videos were updated. Check the errors above.');
  process.exit(1);
}
