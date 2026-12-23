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
    const { queueFolderId, uploadedFolderId } = await getDriveFolders(drive);
    const [{ entries: history }, pending] = await Promise.all([
      readDriveHistory(drive, uploadedFolderId),
      listPendingDriveVideos(drive, queueFolderId),
    ]);

    const folders = {};
    for (const item of pending) {
      folders[item.folderTopic] = (folders[item.folderTopic] || 0) + 1;
    }

    const upcoming = history.slice(-25).reverse();

    return res.status(200).json({
      queueFolderId,
      queueFolderUrl: `https://drive.google.com/drive/folders/${queueFolderId}`,
      pendingCount: pending.length,
      uploadedCount: history.length,
      nextScheduleSlot: getNextScheduleSlot(history, Number(process.env.VIDEOS_PER_DAY || 5), false),
      folders,
      recentHistory: upcoming,
      githubConfigured: Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_OWNER && process.env.GITHUB_REPO),
      pinRequired: Boolean(process.env.DASHBOARD_PIN),
    });
  } catch (err) {
    return res.status(500).json({ error: formatGoogleAuthError(err) || 'Failed to fetch Drive/YouTube status' });
  }
}
