import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';

export const SCOPES = [
  'https://www.googleapis.com/auth/youtube',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/drive',
];

export function resolveLocalSecretsPath(baseDir = process.cwd()) {
  const direct = path.join(baseDir, 'client_secrets.json');
  if (fs.existsSync(direct)) return direct;

  const legacy = 'C:\\Users\\Administrator\\.gemini\\antigravity\\scratch\\youtube-daily-shorts\\client_secrets.json';
  if (fs.existsSync(legacy)) return legacy;

  return null;
}

export function getAuthClientFromEnvOrFile(baseDir = process.cwd()) {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN?.trim();

  if (clientId && clientSecret && refreshToken) {
    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, 'http://127.0.0.1');
    oauth2Client.setCredentials({ refresh_token: refreshToken });
    return oauth2Client;
  }

  if (process.env.GITHUB_ACTIONS === 'true') {
    const status = {
      GOOGLE_CLIENT_ID: Boolean(clientId),
      GOOGLE_CLIENT_SECRET: Boolean(clientSecret),
      GOOGLE_REFRESH_TOKEN: Boolean(refreshToken),
      GEMINI_API_KEY: Boolean(process.env.GEMINI_API_KEY?.trim()),
      DRIVE_QUEUE_FOLDER_ID: Boolean(process.env.DRIVE_QUEUE_FOLDER_ID?.trim()),
      DRIVE_UPLOADED_FOLDER_ID: Boolean(process.env.DRIVE_UPLOADED_FOLDER_ID?.trim()),
    };
    throw new Error(
      `Missing required Google OAuth secrets in GitHub Actions Repository Secrets: ${JSON.stringify(status)}`
    );
  }

  const secretsPath = resolveLocalSecretsPath(baseDir);
  const tokenPath = path.join(baseDir, 'token.json');
  if (!secretsPath || !fs.existsSync(tokenPath)) {
    throw new Error(
      'Missing Google credentials. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN env vars, or run `npm run auth` locally.'
    );
  }

  const rawSecrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
  const creds = rawSecrets.installed || rawSecrets.web;
  const oauth2Client = new google.auth.OAuth2(
    creds.client_id,
    creds.client_secret,
    creds.redirect_uris?.[0] || 'http://127.0.0.1'
  );
  const tokens = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  oauth2Client.setCredentials(tokens);

  oauth2Client.on('tokens', (newTokens) => {
    const merged = { ...tokens, ...newTokens };
    fs.writeFileSync(tokenPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  });

  return oauth2Client;
}

export function formatGoogleAuthError(err) {
  const raw =
    err?.response?.data?.error ||
    err?.cause?.message ||
    err?.message ||
    String(err);
  if (/invalid_grant/i.test(String(raw)) || /invalid_grant/i.test(String(err?.message || ''))) {
    return (
      'Google OAuth refresh token is invalid, expired, or revoked (invalid_grant). ' +
      'If your Google Cloud OAuth app is still in "Testing" mode, refresh tokens expire after 7 days. ' +
      'Publish the app ("In production") in Google Cloud Console -> Google Auth platform -> Audience, ' +
      're-run "npm run auth" locally, and update GOOGLE_REFRESH_TOKEN in GitHub Secrets and Vercel.'
    );
  }
  return err?.message || 'Google authentication or API request failed';
}
