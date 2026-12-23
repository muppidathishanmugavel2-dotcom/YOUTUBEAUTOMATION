import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { google } from 'googleapis';
import { resolveLocalSecretsPath, SCOPES } from './google-auth.mjs';
import { getDriveClient, getDriveFolders, readDriveHistory, saveDriveHistory } from './drive-queue.mjs';

const secretsPath = resolveLocalSecretsPath();
if (!secretsPath) {
  console.error('Missing client_secrets.json in project folder or youtube-daily-shorts.');
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
const creds = raw.installed || raw.web;
const tokenPath = path.join(process.cwd(), 'token.json');

let callbackHost = '127.0.0.1';
let callbackPort = 0;
let callbackPath = '/';
if (raw.web) {
  const localUri = (creds.redirect_uris || []).find((u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u));
  if (localUri) {
    const parsed = new URL(localUri);
    callbackHost = parsed.hostname;
    callbackPort = Number(parsed.port) || 3456;
    callbackPath = parsed.pathname || '/';
  } else {
    callbackPort = 3456;
    callbackPath = '/oauth2callback';
    console.warn(
      `\n[!] Your OAuth client is a Web client without a local redirect URI.\n` +
      `    In Google Cloud Console -> Clients -> Authorized redirect URIs, add:\n` +
      `    http://127.0.0.1:3456/oauth2callback\n`
    );
  }
}

const server = http.createServer();
server.listen(callbackPort, callbackHost, () => {
  const addr = server.address();
  const redirectUri = `http://${callbackHost}:${addr.port}${callbackPath}`;
  const oauth2Client = new google.auth.OAuth2(creds.client_id, creds.client_secret, redirectUri);

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
  });

  console.log('\nOpen this URL to authorize YouTube + Google Drive access:\n');
  console.log(authUrl);
  console.log('\nWaiting on', redirectUri);
  execFile('powershell.exe', ['-NoProfile', '-Command', `Start-Process '${authUrl}'`], () => {});

  server.on('request', async (req, res) => {
    try {
      const reqUrl = new URL(req.url, `http://127.0.0.1:${addr.port}`);
      if (reqUrl.pathname !== callbackPath) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const code = reqUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400);
        res.end('Authorization canceled or missing code.');
        server.close(() => process.exit(1));
        return;
      }

      const { tokens } = await oauth2Client.getToken(code);
      oauth2Client.setCredentials(tokens);
      fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2) + '\n', 'utf8');

      const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
      const ch = await youtube.channels.list({ part: ['snippet'], mine: true });
      const channel = ch.data.items?.[0];

      const drive = getDriveClient(oauth2Client);
      const { queueFolderId, uploadedFolderId } = await getDriveFolders(drive);
      const { fileId, entries } = await readDriveHistory(drive, uploadedFolderId);
      const legacyHistoryPath =
        'C:\\Users\\Administrator\\.gemini\\antigravity\\scratch\\youtube-daily-shorts\\upload-history.json';
      if (entries.length === 0 && fs.existsSync(legacyHistoryPath)) {
        const legacyEntries = JSON.parse(fs.readFileSync(legacyHistoryPath, 'utf8'));
        await saveDriveHistory(drive, uploadedFolderId, fileId, legacyEntries);
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        `<h2>Cloud Setup Authorized!</h2><p>Channel: <b>${channel?.snippet?.title || ''}</b></p><p>Drive Queue Folder ready. You can close this tab.</p>`
      );

      console.log('\n=== COPY THESE SECRETS INTO GITHUB & VERCEL ===');
      console.log('GOOGLE_CLIENT_ID=' + creds.client_id);
      console.log('GOOGLE_CLIENT_SECRET=' + creds.client_secret);
      console.log('GOOGLE_REFRESH_TOKEN=' + (tokens.refresh_token || '<missing - re-run with prompt=consent>'));
      console.log('DRIVE_QUEUE_FOLDER_ID=' + queueFolderId);
      console.log('DRIVE_UPLOADED_FOLDER_ID=' + uploadedFolderId);
      console.log('\nUpload your video folders into this Google Drive folder:');
      console.log(`https://drive.google.com/drive/folders/${queueFolderId}`);

      server.close(() => process.exit(0));
    } catch (err) {
      res.writeHead(500);
      res.end('Error: ' + err.message);
      console.error(err);
      server.close(() => process.exit(1));
    }
  });
});
