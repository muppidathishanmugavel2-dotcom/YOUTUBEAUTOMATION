import { google } from 'googleapis';
import { formatGoogleAuthError, getAuthClientFromEnvOrFile } from '../src/google-auth.mjs';
import {
  getDriveClient,
  getDriveFolders,
  getNextScheduleSlot,
  listPendingDriveVideos,
  readDriveHistory,
} from '../src/drive-queue.mjs';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const auth = getAuthClientFromEnvOrFile();
    const drive = getDriveClient(auth);
    const youtube = google.youtube({ version: 'v3', auth });
    const { queueFolderId, uploadedFolderId } = await getDriveFolders(drive);
    const [{ entries: history }, pending, channelRes] = await Promise.all([
      readDriveHistory(drive, uploadedFolderId),
      listPendingDriveVideos(drive, queueFolderId),
      youtube.channels.list({ part: ['snippet', 'statistics'], mine: true }).catch(() => null),
    ]);

    const ch = channelRes?.data?.items?.[0];
    const channelStats = ch
      ? {
          title: ch.snippet?.title || '',
          subscribers: ch.statistics?.hiddenSubscriberCount
            ? null
            : Number(ch.statistics?.subscriberCount || 0),
          views: Number(ch.statistics?.viewCount || 0),
          videos: Number(ch.statistics?.videoCount || 0),
        }
      : null;

    const folders = {};
    for (const item of pending) {
      folders[item.folderTopic] = (folders[item.folderTopic] || 0) + 1;
    }

    const upcoming = history.slice(-25).reverse();
    const todayIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    let todayCalls = 0;
    let totalTokens = 0;
    const recentVideoIds = [];
    for (const item of history) {
      if (item.geminiTokens) totalTokens += Number(item.geminiTokens) || 0;
      if (item.uploadedAt) {
        const dIst = new Date(new Date(item.uploadedAt).getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
        if (dIst === todayIst) todayCalls += 1;
      }
      const m = String(item.youtubeUrl || '').match(/\/shorts\/([a-zA-Z0-9_-]{6,})|[?&]v=([a-zA-Z0-9_-]{6,})/);
      if (m) recentVideoIds.push(m[1] || m[2]);
    }

    // Check up to 50 most recent uploaded videos for copyright rejections / region blocks (1 quota unit)
    const restrictedVideos = [];
    const idsToCheck = recentVideoIds.slice(-50);
    if (idsToCheck.length > 0) {
      try {
        const vCheck = await youtube.videos.list({
          part: ['snippet', 'status', 'contentDetails'],
          id: idsToCheck,
        });
        for (const v of vCheck.data.items || []) {
          const rejected = v.status?.uploadStatus === 'rejected';
          const blocked = v.contentDetails?.regionRestriction?.blocked || [];
          if (rejected || blocked.length > 0) {
            restrictedVideos.push({
              videoId: v.id,
              title: v.snippet?.title || v.id,
              reason: rejected ? `Rejected (${v.status?.rejectionReason || 'copyright'})` : `Blocked in ${blocked.length} region(s)`,
              studioUrl: `https://studio.youtube.com/video/${v.id}/copyright`,
            });
          }
        }
      } catch {
        // Ignore transient check errors
      }
    }

    const ytUnitsUsedToday = todayCalls * 1700;
    const channelId = ch?.id || '';

    return res.status(200).json({
      queueFolderId,
      queueFolderUrl: `https://drive.google.com/drive/folders/${queueFolderId}`,
      pendingCount: pending.length,
      uploadedCount: history.length,
      nextScheduleSlot: getNextScheduleSlot(history, Number(process.env.VIDEOS_PER_DAY || 5), false),
      channelStats,
      youtubeQuota: {
        usedToday: ytUnitsUsedToday,
        dailyLimit: 10000,
        remainingEst: Math.max(0, 10000 - ytUnitsUsedToday),
        quotaUrl: 'https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas',
      },
      copyrightSummary: {
        checkedCount: idsToCheck.length,
        restrictedCount: restrictedVideos.length,
        restrictedVideos,
        studioCopyrightUrl: channelId
          ? `https://studio.youtube.com/channel/${channelId}/videos/short`
          : 'https://studio.youtube.com/',
      },
      geminiUsage: {
        todayRequests: todayCalls,
        dailyFreeLimitHint: 250,
        trackedTokens: totalTokens,
        quotaUrl: 'https://aistudio.google.com/usage',
        groqUsageUrl: 'https://console.groq.com/settings/usage',
      },
      folders,
      recentHistory: upcoming,
      githubConfigured: Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_OWNER && process.env.GITHUB_REPO),
      pinRequired: Boolean(process.env.DASHBOARD_PIN),
    });
  } catch (err) {
    return res.status(500).json({ error: formatGoogleAuthError(err) || 'Failed to fetch Drive/YouTube status' });
  }
}
