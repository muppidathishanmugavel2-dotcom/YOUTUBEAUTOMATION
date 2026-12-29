import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { google } from 'googleapis';
import { isDatabaseConfigured, logActivity, query } from '../db/client.mjs';

const execFileAsync = promisify(execFile);

export function formatSrtTimestamp(seconds) {
  const ms = Math.max(0, Math.round(Number(seconds) * 1000));
  const hrs = Math.floor(ms / 3600000);
  const mins = Math.floor((ms % 3600000) / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  return (
    `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:` +
    `${String(secs).padStart(2, '0')},${String(rem).padStart(3, '0')}`
  );
}

export function buildSrtFromSegments(segments) {
  return segments
    .map((seg, idx) => {
      const start = formatSrtTimestamp(seg.start);
      const end = formatSrtTimestamp(seg.end);
      return `${idx + 1}\n${start} --> ${end}\n${String(seg.text || '').trim()}\n`;
    })
    .join('\n');
}

export function validateSrtTimestamps(srtContent) {
  const lines = String(srtContent || '').split(/\r?\n/);
  const timeRe = /^(\d{2}:\d{2}:\d{2},\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2},\d{3})$/;
  let cueCount = 0;
  for (const line of lines) {
    const m = line.trim().match(timeRe);
    if (m) {
      if (m[1] >= m[2]) {
        return { valid: false, cueCount, error: `Invalid cue range: ${line}` };
      }
      cueCount += 1;
    }
  }
  return { valid: cueCount > 0, cueCount, error: cueCount === 0 ? 'No valid SRT cues found' : null };
}

export async function extractAudioTrack(videoPath, audioOutPath) {
  await execFileAsync(
    'ffmpeg',
    ['-y', '-i', videoPath, '-vn', '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1', audioOutPath],
    { timeout: 120000 }
  );
  return fs.existsSync(audioOutPath) ? audioOutPath : null;
}

export async function saveAndUploadCaption(auth, { videoId, youtubeVideoId, language = 'en', srtContent, name = 'Auto Subtitles' }) {
  const validation = validateSrtTimestamps(srtContent);
  if (!validation.valid) {
    throw new Error(`Subtitle validation failed: ${validation.error}`);
  }

  let youtubeCaptionId = null;
  let captionStatus = 'validated';

  if (auth && youtubeVideoId) {
    const youtube = google.youtube({ version: 'v3', auth });
    const res = await youtube.captions.insert({
      part: ['snippet'],
      requestBody: {
        snippet: {
          videoId: youtubeVideoId,
          language,
          name,
          isDraft: false,
        },
      },
      media: {
        mimeType: 'application/x-subrip',
        body: srtContent,
      },
    });
    youtubeCaptionId = res.data.id || null;
    captionStatus = 'uploaded';
  }

  if (isDatabaseConfigured() && videoId) {
    await query(
      `INSERT INTO video_transcripts (video_id, language, srt_content, youtube_caption_id, caption_status, accuracy_status)
       VALUES ($1, $2, $3, $4, $5, 'verified')
       ON CONFLICT (video_id, language) DO UPDATE SET
         srt_content = EXCLUDED.srt_content,
         youtube_caption_id = COALESCE(EXCLUDED.youtube_caption_id, video_transcripts.youtube_caption_id),
         caption_status = EXCLUDED.caption_status,
         updated_at = NOW()`,
      [videoId, language, srtContent, youtubeCaptionId, captionStatus]
    );
    await logActivity('subtitle_saved', 'videos', videoId, { language, captionStatus, cues: validation.cueCount });
  }

  return { captionStatus, youtubeCaptionId, cueCount: validation.cueCount };
}
