import fs from 'node:fs';
import { google } from 'googleapis';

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
