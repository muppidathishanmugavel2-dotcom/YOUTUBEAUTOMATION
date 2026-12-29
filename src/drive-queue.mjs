import fs from 'node:fs';
import { Readable } from 'node:stream';
import { google } from 'googleapis';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm|avi)$/i;
const QUEUE_FOLDER_NAME = 'YouTube Shorts Queue';
const UPLOADED_FOLDER_NAME = 'YouTube Shorts Uploaded';
const HISTORY_FILE_NAME = 'upload-history.json';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getDriveClient(auth) {
  return google.drive({ version: 'v3', auth });
}

async function listFolderChildren(drive, folderId) {
  const items = [];
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType, size, parents, createdTime)',
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    if (res.data.files) {
      items.push(...res.data.files);
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return items;
}

export async function findOrCreateRootFolder(drive, name, explicitId = null) {
  if (explicitId) {
    return explicitId;
  }
  const res = await drive.files.list({
    q: `name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`,
    fields: 'files(id, name)',
    pageSize: 10,
  });
  if (res.data.files && res.data.files.length > 0) {
    return res.data.files[0].id;
  }
  const created = await drive.files.create({
    requestBody: { name, mimeType: FOLDER_MIME },
    fields: 'id',
  });
  return created.data.id;
}

export async function ensureSubfolder(drive, parentId, name, cache = new Map()) {
  const key = `${parentId}/${name}`;
  if (cache.has(key)) return cache.get(key);
  const safeName = name.replace(/'/g, "\\'");
  const res = await drive.files.list({
    q: `'${parentId}' in parents and name = '${safeName}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
    fields: 'files(id)',
    pageSize: 5,
  });
  let id;
  if (res.data.files && res.data.files.length > 0) {
    id = res.data.files[0].id;
  } else {
    const created = await drive.files.create({
      requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId] },
      fields: 'id',
    });
    id = created.data.id;
  }
  cache.set(key, id);
  return id;
}

function normalizeFolderId(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return urlMatch ? urlMatch[1] : trimmed;
}

export async function getDriveFolders(drive) {
  const queueFolderId = await findOrCreateRootFolder(
    drive,
    QUEUE_FOLDER_NAME,
    normalizeFolderId(process.env.DRIVE_QUEUE_FOLDER_ID)
  );
  const uploadedFolderId = await findOrCreateRootFolder(
    drive,
    UPLOADED_FOLDER_NAME,
    normalizeFolderId(process.env.DRIVE_UPLOADED_FOLDER_ID)
  );
  return { queueFolderId, uploadedFolderId };
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function listPendingDriveVideos(drive, queueFolderId, maxResults = Infinity, randomize = false) {
  const pending = [];
  const scanLimit = randomize ? Infinity : maxResults;

  async function walk(folderId, pathPrefix) {
    if (pending.length >= scanLimit) return;
    const children = await listFolderChildren(drive, folderId);
    children.sort((a, b) => a.name.localeCompare(b.name));

    const subfolders = [];
    for (const item of children) {
      if (item.mimeType === FOLDER_MIME) {
        const lower = item.name.toLowerCase();
        if (lower === 'uploaded' || lower === 'youtube shorts uploaded') continue;
        subfolders.push(item);
      } else if (item.mimeType?.startsWith('video/') || VIDEO_EXT_RE.test(item.name)) {
        pending.push({
          id: item.id,
          name: item.name,
          mimeType: item.mimeType || 'video/mp4',
          sizeBytes: Number(item.size || 0),
          parentId: folderId,
          folderTopic: pathPrefix || 'General Shorts',
          relativePath: pathPrefix ? `${pathPrefix}/${item.name}` : item.name,
        });
        if (pending.length >= scanLimit) return;
      }
    }

    for (const sub of subfolders) {
      if (pending.length >= scanLimit) return;
      const nextPrefix = pathPrefix ? `${pathPrefix}/${sub.name}` : sub.name;
      await walk(sub.id, nextPrefix);
    }
  }

  await walk(queueFolderId, '');

  if (!randomize || pending.length <= 1) {
    return pending.slice(0, maxResults);
  }

  // Group by folder, shuffle each folder & folder order, then round-robin pick across folders
  const byFolder = new Map();
  for (const item of pending) {
    const list = byFolder.get(item.folderTopic) || [];
    list.push(item);
    byFolder.set(item.folderTopic, list);
  }
  const buckets = shuffleArray(Array.from(byFolder.values())).map((list) => shuffleArray(list));
  const mixed = [];
  let added = true;
  while (added && mixed.length < maxResults) {
    added = false;
    for (const bucket of buckets) {
      if (bucket.length > 0 && mixed.length < maxResults) {
        mixed.push(bucket.pop());
        added = true;
      }
    }
  }
  return mixed;
}

export async function readDriveHistory(drive, uploadedFolderId) {
  const res = await drive.files.list({
    q: `'${uploadedFolderId}' in parents and name = '${HISTORY_FILE_NAME}' and trashed = false`,
    fields: 'files(id, name)',
    pageSize: 5,
  });
  if (!res.data.files || res.data.files.length === 0) {
    return { fileId: null, entries: [] };
  }
  const fileId = res.data.files[0].id;
  const content = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'text' });
  const text = typeof content.data === 'string' ? content.data : JSON.stringify(content.data);
  const parsed = text.trim() ? JSON.parse(text) : [];
  return { fileId, entries: Array.isArray(parsed) ? parsed : [] };
}

export async function saveDriveHistory(drive, uploadedFolderId, existingFileId, entries) {
  const body = Readable.from([JSON.stringify(entries, null, 2) + '\n']);
  if (existingFileId) {
    const res = await drive.files.update({
      fileId: existingFileId,
      media: { mimeType: 'application/json', body },
      fields: 'id',
    });
    return res.data.id;
  }
  const res = await drive.files.create({
    requestBody: {
      name: HISTORY_FILE_NAME,
      parents: [uploadedFolderId],
      mimeType: 'application/json',
    },
    media: { mimeType: 'application/json', body },
    fields: 'id',
  });
  return res.data.id;
}

export async function downloadDriveFile(drive, fileId, destPath) {
  const res = await drive.files.get(
    { fileId, alt: 'media', supportsAllDrives: true },
    { responseType: 'stream' }
  );
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destPath);
    res.data.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    res.data.pipe(out);
  });
}

export async function uploadClipToDriveQueue(drive, parentId, filePath, fileName) {
  const res = await drive.files.create({
    requestBody: {
      name: fileName,
      parents: [parentId],
      mimeType: 'video/mp4',
    },
    media: {
      mimeType: 'video/mp4',
      body: fs.createReadStream(filePath),
    },
    fields: 'id, name',
    supportsAllDrives: true,
  });
  return res.data;
}

export async function deleteOrMoveUploadedDriveFile(
  drive,
  fileId,
  oldParentId,
  uploadedRootId,
  folderTopic,
  folderCache = new Map()
) {
  try {
    await drive.files.delete({
      fileId,
      supportsAllDrives: true,
    });
    return 'deleted';
  } catch (err) {
    // Fallback for shared files where the user isn't the owner so it won't be re-uploaded
    await moveDriveFileToUploaded(drive, fileId, oldParentId, uploadedRootId, folderTopic, folderCache);
    return `moved (${err?.message || 'delete not permitted'})`;
  }
}

export async function moveDriveFileToUploaded(
  drive,
  fileId,
  oldParentId,
  uploadedRootId,
  folderTopic,
  folderCache = new Map()
) {
  const topFolderName = (folderTopic || 'General Shorts').split('/')[0];
  const destFolderId = await ensureSubfolder(drive, uploadedRootId, topFolderName, folderCache);
  await drive.files.update({
    fileId,
    addParents: destFolderId,
    removeParents: oldParentId,
    fields: 'id, parents',
    supportsAllDrives: true,
  });
}

function toIstDateString(date) {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return ist.toISOString().slice(0, 10);
}

function addDaysIstDate(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const DAILY_BASE_SLOTS_IST = [
  { hour: 9, minute: 15 },
  { hour: 12, minute: 30 },
  { hour: 16, minute: 5 },
  { hour: 19, minute: 45 },
  { hour: 22, minute: 30 },
];

function formatSlotWithJitter(dateStr, slot, jitterMinutes = 0) {
  const base = new Date(
    `${dateStr}T${String(slot.hour).padStart(2, '0')}:${String(slot.minute).padStart(2, '0')}:00+05:30`
  );
  base.setMinutes(base.getMinutes() + jitterMinutes);
  const ist = new Date(base.getTime() + IST_OFFSET_MS);
  const iso = ist.toISOString();
  return `${iso.slice(0, 19)}+05:30`;
}

export function getNextScheduleSlot(history, videosPerDay = 5, withJitter = true) {
  const perDay = Math.min(DAILY_BASE_SLOTS_IST.length, Math.max(1, Number(videosPerDay) || 5));
  const now = new Date();
  const minFuture = new Date(now.getTime() + 15 * 60 * 1000);
  const todayIst = toIstDateString(now);

  // Count how many videos are already scheduled on each future/today IST date
  const countsByDate = new Map();
  let latestDate = todayIst;
  for (const item of history) {
    if (!item.scheduledFor) continue;
    const d = toIstDateString(new Date(item.scheduledFor));
    countsByDate.set(d, (countsByDate.get(d) || 0) + 1);
    if (d > latestDate) latestDate = d;
  }

  let checkDate = todayIst;
  for (let dayOffset = 0; dayOffset < 3650; dayOffset += 1) {
    const usedCount = countsByDate.get(checkDate) || 0;
    if (usedCount < perDay) {
      for (let slotIdx = usedCount; slotIdx < perDay; slotIdx += 1) {
        const slot = DAILY_BASE_SLOTS_IST[slotIdx];
        const jitter = withJitter ? Math.floor(Math.random() * 15) - 7 : 0;
        const candidateIso = formatSlotWithJitter(checkDate, slot, jitter);
        if (new Date(candidateIso) > minFuture) {
          return candidateIso;
        }
      }
    }
    checkDate = addDaysIstDate(checkDate, 1);
  }

  return formatSlotWithJitter(addDaysIstDate(latestDate, 1), DAILY_BASE_SLOTS_IST[0], 0);
}
