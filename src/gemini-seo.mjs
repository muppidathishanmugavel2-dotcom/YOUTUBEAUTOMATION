import fs from 'node:fs';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const TARGET_LANGS = ['es', 'hi', 'pt', 'fr', 'ar', 'id', 'de', 'ja'];

function buildFallbackMetadata(fileName, folderTopic, index) {
  const cleanFolder = (folderTopic || 'Shorts')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
    ?.replace(/[-_]+/g, ' ')
    .replace(/\d+-\d+-\d+T\d+Z.*/i, '')
    .trim() || 'Viral';
  const topicTag = cleanFolder.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'viral';
  const title = `${cleanFolder} Moment #${index} #shorts #${topicTag}`.slice(0, 85);
  const description = `Watch this ${cleanFolder} Short! Subscribe for daily Shorts.\n\n#shorts #${topicTag} #trending #viral`;
  return {
    title,
    description,
    tags: ['shorts', 'youtube shorts', 'viral shorts', 'trending', cleanFolder.toLowerCase(), topicTag],
    category: '22',
    defaultLanguage: 'en',
    localizations: {},
  };
}

async function uploadFileToGemini(apiKey, filePath, mimeType, displayName) {
  const sizeBytes = fs.statSync(filePath).size;
  const startRes = await fetch(`${GEMINI_BASE}/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(sizeBytes),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
  });

  if (!startRes.ok) {
    throw new Error(`Gemini file start failed (${startRes.status}): ${await startRes.text()}`);
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw new Error('Gemini upload URL header missing');
  }

  const fileBytes = fs.readFileSync(filePath);
  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(sizeBytes),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: fileBytes,
  });

  if (!uploadRes.ok) {
    throw new Error(`Gemini file upload failed (${uploadRes.status}): ${await uploadRes.text()}`);
  }
  const uploaded = await uploadRes.json();
  const fileObj = uploaded.file;
  if (!fileObj?.name || !fileObj?.uri) {
    throw new Error('Gemini upload response missing file URI');
  }

  // Poll until ACTIVE (up to 60s)
  let state = fileObj.state;
  for (let i = 0; i < 20 && state === 'PROCESSING'; i += 1) {
    await new Promise((r) => setTimeout(r, 3000));
    const checkRes = await fetch(`${GEMINI_BASE}/v1beta/${fileObj.name}?key=${encodeURIComponent(apiKey)}`);
    if (checkRes.ok) {
      const checkJson = await checkRes.json();
      state = checkJson.state;
    }
  }
  if (state !== 'ACTIVE') {
    throw new Error(`Gemini file did not become ACTIVE (state=${state})`);
  }
  return fileObj;
}

async function deleteGeminiFile(apiKey, fileName) {
  try {
    await fetch(`${GEMINI_BASE}/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`, {
      method: 'DELETE',
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function generateGlobalShortsSeo({ filePath, mimeType, fileName, folderTopic, index }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.warn('GEMINI_API_KEY not set; using fallback metadata.');
    return buildFallbackMetadata(fileName, folderTopic, index);
  }

  let geminiFile = null;
  try {
    geminiFile = await uploadFileToGemini(apiKey, filePath, mimeType || 'video/mp4', fileName);

    const prompt = `You are a YouTube Shorts SEO & global growth expert.
Analyze this Short video (visuals, captions, and audio) along with its folder context: "${folderTopic}".
Return ONLY valid JSON matching this schema:
{
  "title": "Catchy curiosity-driven English title <= 85 chars ending with #shorts and 1 topic hashtag",
  "description": "Engaging 2-line summary + call-to-action to subscribe + 3 to 5 relevant trending hashtags",
  "tags": ["10 to 15 high-search SEO keywords without #"],
  "category": "YouTube categoryId string: 28 (Science & Tech), 27 (Education), 24 (Entertainment), 22 (People & Blogs), or 10 (Music)",
  "defaultLanguage": "en",
  "localizations": {
    "es": { "title": "<= 90 chars Spanish title with #shorts", "description": "Spanish description + hashtags" },
    "hi": { "title": "<= 90 chars Hindi title with #shorts", "description": "Hindi description + hashtags" },
    "pt": { "title": "<= 90 chars Portuguese title with #shorts", "description": "Portuguese description + hashtags" },
    "fr": { "title": "<= 90 chars French title with #shorts", "description": "French description + hashtags" },
    "ar": { "title": "<= 90 chars Arabic title with #shorts", "description": "Arabic description + hashtags" },
    "id": { "title": "<= 90 chars Indonesian title with #shorts", "description": "Indonesian description + hashtags" },
    "de": { "title": "<= 90 chars German title with #shorts", "description": "German description + hashtags" },
    "ja": { "title": "<= 90 chars Japanese title with #shorts", "description": "Japanese description + hashtags" }
  }
}`;

    const genRes = await fetch(
      `${GEMINI_BASE}/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { file_data: { mime_type: geminiFile.mimeType || mimeType || 'video/mp4', file_uri: geminiFile.uri } },
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.7,
          },
        }),
      }
    );

    if (!genRes.ok) {
      throw new Error(`Gemini generateContent failed (${genRes.status}): ${await genRes.text()}`);
    }
    const genJson = await genRes.json();
    const rawText = genJson.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error('Empty response from Gemini');
    }
    const parsed = JSON.parse(rawText);

    const localizations = {};
    for (const lang of TARGET_LANGS) {
      const entry = parsed.localizations?.[lang];
      if (entry?.title) {
        localizations[lang] = {
          title: String(entry.title).slice(0, 100),
          description: String(entry.description || '').slice(0, 5000),
        };
      }
    }

    return {
      title: String(parsed.title || `Short #${index} #shorts`).slice(0, 100),
      description: String(parsed.description || '#shorts').slice(0, 5000),
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean).slice(0, 15)
        : ['shorts'],
      category: String(parsed.category || '22'),
      defaultLanguage: String(parsed.defaultLanguage || 'en'),
      localizations,
    };
  } catch (err) {
    console.warn(`Gemini SEO fallback for ${fileName}:`, err.message);
    return buildFallbackMetadata(fileName, folderTopic, index);
  } finally {
    if (geminiFile?.name) {
      await deleteGeminiFile(apiKey, geminiFile.name);
    }
  }
}
