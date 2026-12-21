import { getAuthClientFromEnvOrFile } from './google-auth.mjs';
import {
  getDriveClient,
  getDriveFolders,
  getNextScheduleSlot,
  listPendingDriveVideos,
  readDriveHistory,
} from './drive-queue.mjs';

const auth = getAuthClientFromEnvOrFile();
const drive = getDriveClient(auth);
const { queueFolderId, uploadedFolderId } = await getDriveFolders(drive);
const { entries: history } = await readDriveHistory(drive, uploadedFolderId);
const pending = await listPendingDriveVideos(drive, queueFolderId);

const byFolder = {};
for (const item of pending) {
  byFolder[item.folderTopic] = (byFolder[item.folderTopic] || 0) + 1;
}

console.log(
  JSON.stringify(
    {
      queueFolderId,
      queueFolderUrl: `https://drive.google.com/drive/folders/${queueFolderId}`,
      uploadedFolderId,
      pendingCount: pending.length,
      uploadedCount: history.length,
      nextScheduleSlot: getNextScheduleSlot(history, Number(process.env.PUBLISH_HOUR_IST || 16)),
      folders: byFolder,
    },
    null,
    2
  )
);
