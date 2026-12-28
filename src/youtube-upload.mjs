import fs from 'node:fs';
import { google } from 'googleapis';
import { cleanTopicName } from './gemini-seo.mjs';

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

export async function uploadScheduledShort(auth, { filePath, seo, publishAt }) {
  const youtube = google.youtube({ version: 'v3', auth });

  const publishDate = new Date(publishAt);
  if (Number.isNaN(publishDate.getTime()) || publishDate.getTime() <= Date.now()) {
    throw new Error(`Invalid or non-future publishAt timestamp: ${publishAt}`);
  }

  const hasLocalizations = seo.localizations && Object.keys(seo.localizations).length > 0;
  const parts = ['snippet', 'status'];
  if (hasLocalizations) parts.push('localizations');

  const requestBody = {
    snippet: {
      title: seo.title.slice(0, 100),
      description: seo.description,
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
    languages: hasLocalizations ? Object.keys(seo.localizations) : [],
  };
}
