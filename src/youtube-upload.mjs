import fs from 'node:fs';
import { google } from 'googleapis';
import { cleanTopicName } from './gemini-seo.mjs';

const DEFAULT_DISCLAIMER =
  'Disclaimer: This video is shared for educational, informational, and motivational purposes only. ' +
  'All rights, credits, and trademarks belong to their respective owners. No copyright infringement is intended.';

export function appendSafetyDisclaimer(description) {
  const base = String(description || '').trim();
  const disclaimer = (process.env.YOUTUBE_DISCLAIMER || DEFAULT_DISCLAIMER).trim();
  if (!disclaimer || base.toLowerCase().includes('disclaimer:')) {
    return base.slice(0, 5000);
  }
  const combined = base ? `${base}\n\n---\n${disclaimer}` : disclaimer;
  return combined.slice(0, 5000);
}

const DEFAULT_LOCATIONS = [
  { label: 'Mumbai, India', latitude: 19.076, longitude: 72.8777 },
  { label: 'New York, USA', latitude: 40.7128, longitude: -74.006 },
  { label: 'Chennai, India', latitude: 13.0827, longitude: 80.2707 },
  { label: 'London, UK', latitude: 51.5072, longitude: -0.1276 },
  { label: 'Bengaluru, India', latitude: 12.9716, longitude: 77.5946 },
  { label: 'Dubai, UAE', latitude: 25.2048, longitude: 55.2708 },
  { label: 'New Delhi, India', latitude: 28.6139, longitude: 77.209 },
  { label: 'Singapore', latitude: 1.3521, longitude: 103.8198 },
  { label: 'Hyderabad, India', latitude: 17.385, longitude: 78.4867 },
  { label: 'Toronto, Canada', latitude: 43.6532, longitude: -79.3832 },
  { label: 'Kolkata, India', latitude: 22.5726, longitude: 88.3639 },
  { label: 'Sydney, Australia', latitude: -33.8688, longitude: 151.2093 },
];

export function pickUploadLocation(index = 0) {
  const custom = process.env.YOUTUBE_LOCATION?.trim();
  if (custom) {
    const lat = Number(process.env.YOUTUBE_LAT);
    const lng = Number(process.env.YOUTUBE_LNG);
    return {
      label: custom,
      latitude: Number.isFinite(lat) ? lat : null,
      longitude: Number.isFinite(lng) ? lng : null,
    };
  }
  const idx = Math.abs(Number(index) || 0) % DEFAULT_LOCATIONS.length;
  return DEFAULT_LOCATIONS[idx];
}

export async function setVideoThumbnail(auth, videoId, thumbPath) {
  if (!thumbPath || !fs.existsSync(thumbPath)) return false;
  const youtube = google.youtube({ version: 'v3', auth });
  try {
    await youtube.thumbnails.set({
      videoId,
      media: {
        mimeType: 'image/jpeg',
        body: fs.createReadStream(thumbPath),
      },
    });
    return true;
  } catch (err) {
    console.warn(
      `Thumbnail upload skipped for ${videoId} (ensure YouTube Intermediate Features / phone verification is enabled):`,
      err.message
    );
    return false;
  }
}

export async function assignVideoToTopicPlaylist(auth, videoId, folderTopic, playlistCache = new Map()) {
  const title = cleanTopicName(folderTopic).slice(0, 150);
  const key = title.toLowerCase();
  const youtube = google.youtube({ version: 'v3', auth });

  try {
    if (!playlistCache.has('__loaded__')) {
      const listRes = await youtube.playlists.list({
        part: ['snippet'],
        mine: true,
        maxResults: 50,
      });
      for (const pl of listRes.data.items || []) {
        const plTitle = pl.snippet?.title?.trim().toLowerCase();
        if (plTitle && pl.id) {
          playlistCache.set(plTitle, pl.id);
        }
      }
      playlistCache.set('__loaded__', 'true');
    }

    let playlistId = playlistCache.get(key);
    if (!playlistId) {
      const created = await youtube.playlists.insert({
        part: ['snippet', 'status'],
        requestBody: {
          snippet: {
            title,
            description: `${title} — curated Shorts & insights by Insight To Knowledge.`,
          },
          status: { privacyStatus: 'public' },
        },
      });
      playlistId = created.data.id;
      if (playlistId) {
        playlistCache.set(key, playlistId);
        console.log(`Created YouTube playlist: "${title}" (${playlistId})`);
      }
    }

    if (playlistId) {
      await youtube.playlistItems.insert({
        part: ['snippet'],
        requestBody: {
          snippet: {
            playlistId,
            resourceId: { kind: 'youtube#video', videoId },
          },
        },
      });
      return { playlistId, title };
    }
  } catch (err) {
    console.warn(`Playlist assignment skipped for ${videoId} (${title}):`, err.message);
  }
  return null;
}

export async function uploadScheduledShort(auth, { filePath, seo, publishAt, index = 0 }) {
  const youtube = google.youtube({ version: 'v3', auth });

  const publishDate = new Date(publishAt);
  if (Number.isNaN(publishDate.getTime()) || publishDate.getTime() <= Date.now()) {
    throw new Error(`Invalid or non-future publishAt timestamp: ${publishAt}`);
  }

  const hasLocalizations = seo.localizations && Object.keys(seo.localizations).length > 0;
  const loc = pickUploadLocation(index);
  const parts = ['snippet', 'status', 'recordingDetails'];
  if (hasLocalizations) parts.push('localizations');

  const requestBody = {
    snippet: {
      title: seo.title.slice(0, 100),
      description: appendSafetyDisclaimer(seo.description),
      tags: (seo.tags || ['shorts']).slice(0, 15),
      categoryId: String(seo.category || '22'),
      defaultLanguage: seo.defaultLanguage || 'en',
      defaultAudioLanguage: seo.defaultLanguage || 'en',
    },
    status: {
      privacyStatus: 'private',
      publishAt: publishDate.toISOString(),
      selfDeclaredMadeForKids: false,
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

  const res = await youtube.videos.insert({
    part: parts,
    requestBody,
    media: {
      body: fs.createReadStream(filePath),
    },
  });

  const videoId = res.data.id;
  return {
    videoId,
    url: `https://youtube.com/shorts/${videoId}`,
    studioUrl: `https://studio.youtube.com/video/${videoId}/edit`,
    title: res.data.snippet?.title || seo.title,
    publishAt: res.data.status?.publishAt || publishDate.toISOString(),
    location: loc.label,
    languages: hasLocalizations ? Object.keys(seo.localizations) : [],
  };
}
