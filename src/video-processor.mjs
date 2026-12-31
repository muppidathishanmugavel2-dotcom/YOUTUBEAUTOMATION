import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CLIP_SECONDS = 58;
const MAX_SHORT_SECONDS = 60.5;
const MIN_TRAILING_SECONDS = 5;

export async function probeVideo(filePath) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 30000 }
    );
    const parsed = JSON.parse(stdout);
    const stream = parsed.streams?.[0] || {};
    const duration = Number(parsed.format?.duration || 0);
    return {
      duration,
      width: Number(stream.width || 0),
      height: Number(stream.height || 0),
    };
  } catch {
    return null;
  }
}

export async function splitLongVideoIntoShorts(inputPath, outDir, originalName) {
  const info = await probeVideo(inputPath);
  if (!info || info.duration <= MAX_SHORT_SECONDS) {
    return null;
  }

  fs.mkdirSync(outDir, { recursive: true });
  const ext = path.extname(originalName) || '.mp4';
  const stem = path.basename(originalName, ext).replace(/[^a-zA-Z0-9._-]+/g, '_');
  const isHorizontal = info.width > 0 && info.height > 0 && info.width > info.height;

  const segments = [];
  for (let start = 0; start < info.duration; start += CLIP_SECONDS) {
    const remaining = info.duration - start;
    if (remaining < MIN_TRAILING_SECONDS && segments.length > 0) break;
    segments.push({ start, duration: Math.min(CLIP_SECONDS, remaining) });
  }

  const clips = [];
  for (let i = 0; i < segments.length; i += 1) {
    const partNum = i + 1;
    const partLabel = `${String(partNum).padStart(2, '0')}_of_${String(segments.length).padStart(2, '0')}`;
    const clipName = `${stem}_part_${partLabel}.mp4`;
    const clipPath = path.join(outDir, clipName);
    const { start, duration } = segments[i];

    const args = [
      '-y',
      '-ss',
      String(start),
      '-i',
      inputPath,
      '-t',
      String(duration),
    ];

    if (isHorizontal) {
      // Convert 16:9 horizontal long video into 9:16 vertical Short with blurred background
      args.push(
        '-filter_complex',
        '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:5[bg];' +
          '[0:v]scale=1080:-2:force_original_aspect_ratio=decrease[fg];' +
          '[bg][fg]overlay=(W-w)/2:(H-h)/2'
      );
    }

    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      clipPath
    );

    await execFileAsync('ffmpeg', args, { timeout: 180000 });
    clips.push({ filePath: clipPath, name: clipName, partNumber: partNum, totalParts: segments.length });
  }

  return clips;
}

export async function swapRoyaltyFreeAudio(inputPath, outputPath, musicDir) {
  const tracks = fs.existsSync(musicDir)
    ? fs.readdirSync(musicDir).filter((f) => /\.(mp3|wav|m4a|aac|ogg)$/i.test(f))
    : [];

  try {
    if (tracks.length > 0) {
      const picked = tracks[Math.floor(Math.random() * tracks.length)];
      const trackPath = path.join(musicDir, picked);
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          inputPath,
          '-stream_loop',
          '-1',
          '-i',
          trackPath,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-shortest',
          '-movflags',
          '+faststart',
          outputPath,
        ],
        { timeout: 120000 }
      );
      return fs.existsSync(outputPath) ? { filePath: outputPath, track: picked } : null;
    }

    // Fallback if music/ has no tracks yet: replace copyrighted audio with a soft copyright-free ambient chord
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=220:sample_rate=44100',
        '-filter_complex',
        '[1:a]volume=0.04[bg]',
        '-map',
        '0:v:0',
        '-map',
        '[bg]',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-shortest',
        '-movflags',
        '+faststart',
        outputPath,
      ],
      { timeout: 120000 }
    );
    return fs.existsSync(outputPath) ? { filePath: outputPath, track: 'ambient_fallback' } : null;
  } catch (err) {
    console.warn('Audio swap skipped (ffmpeg failed):', err.stderr || err.message);
    return null;
  }
}

export async function applyLogoWatermark(inputPath, outputPath, logoPath) {
  if (!logoPath || !fs.existsSync(logoPath)) {
    console.warn('Logo watermark skipped: logo file missing at', logoPath);
    return inputPath;
  }
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-i',
        logoPath,
        '-filter_complex',
        '[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[base];' +
          '[1:v]scale=150:-1,format=rgba[wm];' +
          '[base][wm]overlay=W-w-24:120[out]',
        '-map',
        '[out]',
        '-map',
        '0:a?',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        outputPath,
      ],
      { timeout: 120000 }
    );
    return fs.existsSync(outputPath) ? outputPath : inputPath;
  } catch (err) {
    console.error('Logo watermark failed:', err.stderr || err.message);
    return inputPath;
  }
}

export async function generateBrandedThumbnail(inputPath, outputPath, logoPath) {
  try {
    const args = ['-y', '-ss', '2', '-i', inputPath];
    if (logoPath && fs.existsSync(logoPath)) {
      args.push(
        '-i',
        logoPath,
        '-filter_complex',
        '[0:v]scale=1080:-2[base];[1:v]scale=140:-1[wm];[base][wm]overlay=W-w-32:32'
      );
    } else {
      args.push('-vf', 'scale=1080:-2');
    }
    args.push('-frames:v', '1', '-q:v', '3', outputPath);
    await execFileAsync('ffmpeg', args, { timeout: 30000 });
    return fs.existsSync(outputPath) ? outputPath : null;
  } catch (err) {
    console.warn('Thumbnail generation skipped:', err.message);
    return null;
  }
}
