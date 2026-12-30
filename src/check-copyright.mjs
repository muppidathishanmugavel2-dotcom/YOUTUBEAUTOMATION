import { google } from 'googleapis';
import { formatGoogleAuthError, getAuthClientFromEnvOrFile } from './google-auth.mjs';
import { closePool, isDatabaseConfigured, logActivity, query } from './db/client.mjs';

const actionMode = (process.env.ACTION_MODE || 'report').toLowerCase(); // report | private | delete

let auth;
try {
  auth = getAuthClientFromEnvOrFile();
} catch (err) {
  console.error('Auth failed:', formatGoogleAuthError(err));
  process.exit(1);
}

const youtube = google.youtube({ version: 'v3', auth });

try {
  const chRes = await youtube.channels.list({ part: ['contentDetails'], mine: true });
  const uploadsPlaylistId = chRes.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploadsPlaylistId) {
    console.log('No uploads playlist found on channel.');
    process.exit(0);
  }

  const videoIds = [];
  let pageToken;
  do {
    const plRes = await youtube.playlistItems.list({
      part: ['contentDetails'],
      playlistId: uploadsPlaylistId,
      maxResults: 50,
      pageToken,
    });
    for (const item of plRes.data.items || []) {
      const vid = item.contentDetails?.videoId;
      if (vid) videoIds.push(vid);
    }
    pageToken = plRes.data.nextPageToken;
  } while (pageToken && videoIds.length < 500);

  console.log(`Scanning ${videoIds.length} channel video(s) for copyright rejections & region blocks...`);
  const flagged = [];

  for (let i = 0; i < videoIds.length; i += 50) {
    const chunk = videoIds.slice(i, i + 50);
    const vRes = await youtube.videos.list({
      part: ['snippet', 'status', 'contentDetails'],
      id: chunk,
    });

    for (const v of vRes.data.items || []) {
      const uploadStatus = v.status?.uploadStatus;
      const rejectionReason = v.status?.rejectionReason;
      const blockedRegions = v.contentDetails?.regionRestriction?.blocked || [];
      const isRejected = uploadStatus === 'rejected';
      const isBlocked = blockedRegions.length > 0;

      if (isRejected || isBlocked) {
        const entry = {
          videoId: v.id,
          title: v.snippet?.title || '',
          privacyStatus: v.status?.privacyStatus,
          uploadStatus,
          rejectionReason: rejectionReason || null,
          blockedCountriesCount: blockedRegions.length,
          studioUrl: `https://studio.youtube.com/video/${v.id}/copyright`,
          actionTaken: 'reported',
        };

        if (actionMode === 'private' && v.status?.privacyStatus !== 'private') {
          await youtube.videos.update({
            part: ['status'],
            requestBody: { id: v.id, status: { ...v.status, privacyStatus: 'private' } },
          });
          entry.actionTaken = 'set_private';
        } else if (actionMode === 'delete') {
          await youtube.videos.delete({ id: v.id });
          entry.actionTaken = 'deleted';
        }

        if (isDatabaseConfigured()) {
          await query(
            `UPDATE videos v
             SET policy_status = 'blocked',
                 policy_flags = COALESCE(policy_flags, '[]'::jsonb) || $2::jsonb,
                 updated_at = NOW()
             FROM publishing_queue pq
             WHERE pq.video_id = v.id AND pq.youtube_video_id = $1`,
            [v.id, JSON.stringify([isRejected ? `rejected:${rejectionReason}` : `blocked:${blockedRegions.length}_regions`])]
          );
        }

        flagged.push(entry);
      }
    }
  }

  if (isDatabaseConfigured()) {
    await logActivity('copyright_scan', 'youtube', 'channel', {
      scanned: videoIds.length,
      flaggedCount: flagged.length,
      actionMode,
    });
  }

  console.log(JSON.stringify({ scanned: videoIds.length, flaggedCount: flagged.length, actionMode, flagged }, null, 2));
} finally {
  await closePool();
}
