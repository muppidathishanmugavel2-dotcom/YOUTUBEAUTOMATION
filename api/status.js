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
    for (const item of history) {
      if (item.geminiTokens) totalTokens += Number(item.geminiTokens) || 0;
      if (item.uploadedAt) {
        const dIst = new Date(new Date(item.uploadedAt).getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
        if (dIst === todayIst) todayCalls += 1;
      }
    }

    return res.status(200).json({
      queueFolderId,
      queueFolderUrl: `https://drive.google.com/drive/folders/${queueFolderId}`,
      pendingCount: pending.length,
      uploadedCount: history.length,
      nextScheduleSlot: getNextScheduleSlot(history, Number(process.env.VIDEOS_PER_DAY || 5), false),
      channelStats,
      geminiUsage: {
        todayRequests: todayCalls,
        dailyFreeLimitHint: 250,
        trackedTokens: totalTokens,
        quotaUrl: 'https://aistudio.google.com/usage',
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
