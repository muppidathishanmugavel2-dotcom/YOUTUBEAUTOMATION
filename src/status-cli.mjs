import fs from 'node:fs';
import path from 'node:path';
import { getAuthClientFromEnvOrFile, resolveLocalSecretsPath } from './google-auth.mjs';
import {
  getDriveClient,
  getDriveFolders,
  getNextScheduleSlot,
  listPendingDriveVideos,
  readDriveHistory,
  saveDriveHistory,
} from './drive-queue.mjs';

const auth = getAuthClientFromEnvOrFile();
const drive = getDriveClient(auth);
const { queueFolderId, uploadedFolderId } = await getDriveFolders(drive);
const { fileId, entries: existingHistory } = await readDriveHistory(drive, uploadedFolderId);
let history = existingHistory;

const legacyHistoryPath =
  'C:\\Users\\Administrator\\.gemini\\antigravity\\scratch\\youtube-daily-shorts\\upload-history.json';
if (history.length === 0 && fs.existsSync(legacyHistoryPath)) {
  history = JSON.parse(fs.readFileSync(legacyHistoryPath, 'utf8'));
  await saveDriveHistory(drive, uploadedFolderId, fileId, history);
}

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
      nextScheduleSlot: getNextScheduleSlot(history, Number(process.env.VIDEOS_PER_DAY || 5), false),
      folders: byFolder,
    },
    null,
    2
  )
);

if (process.argv.includes('--secrets')) {
  const secretsPath = resolveLocalSecretsPath();
  const tokenPath = path.join(process.cwd(), 'token.json');
  if (secretsPath && fs.existsSync(tokenPath)) {
    const rawSecrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    const creds = rawSecrets.installed || rawSecrets.web;
    const tokens = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    console.log('\n=== GITHUB & VERCEL SECRETS ===');
    console.log('GOOGLE_CLIENT_ID=' + creds.client_id);
    console.log('GOOGLE_CLIENT_SECRET=' + creds.client_secret);
    console.log('GOOGLE_REFRESH_TOKEN=' + (tokens.refresh_token || '<missing>'));
    console.log('DRIVE_QUEUE_FOLDER_ID=' + queueFolderId);
    console.log('DRIVE_UPLOADED_FOLDER_ID=' + uploadedFolderId);
  }
}
