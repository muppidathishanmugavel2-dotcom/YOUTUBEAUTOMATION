import fs from 'node:fs';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const GROQ_BASE = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
const GEMINI_MODELS = Array.from(
  new Set(
    [
      process.env.GEMINI_MODEL,
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-flash-latest',
      'gemini-2.0-flash',
    ].filter(Boolean)
  )
);
const TARGET_LANGS = ['es', 'hi', 'pt', 'fr', 'ar', 'id', 'de', 'ja'];

export function cleanTopicName(folderTopic) {
  const raw = (folderTopic || 'Shorts')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
    ?.replace(/\d{4}-\d{2}-\d{2}T[\d:]+Z.*/i, '')
    .replace(/\b\d+\s*(to|-)\s*\d+\b/gi, '')
    .replace(/\b\d+\+\s*/g, '')
    .replace(/^\d+\s+/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw || /^(reels?|shorts?|videos?)$/i.test(raw)) {
    return 'Daily Motivation';
  }
  return raw;
}

function buildFallbackMetadata(fileName, folderTopic, index) {
  const cleanFolder = cleanTopicName(folderTopic);
  const topicTag = cleanFolder.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'viral';
  const hooks = [
    `This ${cleanFolder} Truth Will Change Your Perspective #shorts`,
    `Watch This Before You Give Up (${cleanFolder}) #shorts`,
    `99% People Miss This ${cleanFolder} Secret #shorts`,
    `One ${cleanFolder} Habit That Changes Everything #shorts`,
    `Stop Scrolling & Hear This ${cleanFolder} Advice #shorts`,
  ];
  const title = hooks[(index - 1) % hooks.length].slice(0, 85);
  const description = `${cleanFolder} — watch till the end! Follow for daily high-impact Shorts.\n\n#shorts #youtubeshorts #viralshorts #trending #${topicTag} #mindset #growth`;
  return {
    title,
    description,
    tags: [
      'shorts',
      'youtube shorts',
      'viral shorts',
      'trending shorts',
      'trending',
      cleanFolder.toLowerCase(),
      topicTag,
      'motivation',
      'mindset',
      'daily inspiration',
    ],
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

function parseGeminiJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const jsonSlice = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(jsonSlice);
}

async function discoverFlashModels(apiKey) {
  try {
    const res = await fetch(`${GEMINI_BASE}/v1beta/models?key=${encodeURIComponent(apiKey)}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || [])
      .filter(
        (m) =>
          m.supportedGenerationMethods?.includes('generateContent') &&
          /gemini.*flash/i.test(m.name || '') &&
          !/thinking|image|tts|live|audio|robotics/i.test(m.name || '')
      )
      .map((m) => m.name.replace(/^models\//, ''))
      .slice(0, 2);
  } catch {
    return [];
  }
}

export async function callGeminiWithFallback(apiKey, parts) {
  const errors = [];
  const tried = new Set();
  const candidates = [...GEMINI_MODELS];

  for (let idx = 0; idx < candidates.length; idx += 1) {
    const model = candidates[idx];
    if (tried.has(model)) continue;
    tried.add(model);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const genRes = await fetch(
        `${GEMINI_BASE}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.75,
            },
          }),
        }
      );

      if (genRes.ok) {
        const genJson = await genRes.json();
        const rawText = genJson.candidates?.[0]?.content?.parts?.[0]?.text;
        if (rawText) {
          const parsed = parseGeminiJson(rawText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsed._usageTokens = Number(genJson.usageMetadata?.totalTokenCount || 0);
          }
          return parsed;
        }
        errors.push(`${model}: empty response`);
        break;
      }

      const errText = await genRes.text();
      errors.push(`${model} (${genRes.status}): ${errText.slice(0, 220)}`);
      if (genRes.status === 429 || genRes.status >= 500) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      break;
    }

    if (idx === GEMINI_MODELS.length - 1) {
      const discovered = await discoverFlashModels(apiKey);
      for (const m of discovered) {
        if (!tried.has(m)) candidates.push(m);
      }
    }
  }
  throw new Error(`All Gemini models failed -> ${errors.join(' | ')}`);
}

export async function callGroqSeo(apiKey, prompt) {
  const errors = [];
  for (const model of GROQ_MODELS) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await fetch(GROQ_BASE, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          temperature: 0.75,
        }),
      });

      if (res.ok) {
        const json = await res.json();
        const rawText = json.choices?.[0]?.message?.content;
        if (rawText) {
          const parsed = parseGeminiJson(rawText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsed._usageTokens = Number(json.usage?.total_tokens || 0);
          }
          return parsed;
        }
        errors.push(`${model}: empty response`);
        break;
      }

      const errText = await res.text();
      errors.push(`${model} (${res.status}): ${errText.slice(0, 200)}`);
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      break;
    }
  }
  throw new Error(`All Groq models failed -> ${errors.join(' | ')}`);
}

function buildSeoResult(parsed, fallbackTitle) {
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
    title: String(parsed.title || fallbackTitle).slice(0, 100),
    description: String(parsed.description || '#shorts').slice(0, 5000),
    tags: Array.isArray(parsed.tags)
      ? parsed.tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean).slice(0, 15)
      : ['shorts'],
    category: String(parsed.category || '22'),
    defaultLanguage: String(parsed.defaultLanguage || 'en'),
    localizations,
    usageTokens: Number(parsed._usageTokens || 0),
  };
}

export async function generateTextShortsSeo({ fileName, folderTopic, index, avoidTitles = [] }) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey && !groqKey) {
    throw new Error('GEMINI_API_KEY or GROQ_API_KEY is required to generate SEO titles.');
  }

  const cleanTopic = cleanTopicName(folderTopic);
  const recentAvoid = avoidTitles.slice(-25).map((t) => `- ${t}`).join('\n');
  const prompt = `You are a YouTube Shorts SEO & viral organic growth strategist.
Generate a completely UNIQUE, high-CTR YouTube Shorts title, description, tags, and 8-language localizations.
Video niche/topic: "${cleanTopic}" (file: "${fileName}", item #${index}).
Rules:
- Title MUST be 45-70 characters, strong curiosity/emotional/value hook, ending with "#shorts" and 1 relevant niche hashtag.
- NEVER use generic patterns like "Moment #", "1 To 100", or "#1to100".
- Title MUST be completely different from these already-used titles:
${recentAvoid || '(none)'}
- Description: 2 engaging keyword-rich lines + subscribe CTA + 3 to 5 relevant trending hashtags.
- Tags: 10 to 15 high-search SEO keywords (no #).
Return ONLY valid JSON:
{
  "title": "Unique curiosity-driven English title <= 70 chars ending with #shorts #niche",
  "description": "2-line keyword-rich hook + CTA + 3 to 5 hashtags",
  "tags": ["10 to 15 high-search SEO keywords without #"],
  "category": "YouTube categoryId string: 28 (Science & Tech), 27 (Education), 24 (Entertainment), 22 (People & Blogs), or 10 (Music)",
  "defaultLanguage": "en",
  "localizations": {
    "es": { "title": "<= 85 chars Spanish title with #shorts", "description": "Spanish description + hashtags" },
    "hi": { "title": "<= 85 chars Hindi title with #shorts", "description": "Hindi description + hashtags" },
    "pt": { "title": "<= 85 chars Portuguese title with #shorts", "description": "Portuguese description + hashtags" },
    "fr": { "title": "<= 85 chars French title with #shorts", "description": "French description + hashtags" },
    "ar": { "title": "<= 85 chars Arabic title with #shorts", "description": "Arabic description + hashtags" },
    "id": { "title": "<= 85 chars Indonesian title with #shorts", "description": "Indonesian description + hashtags" },
    "de": { "title": "<= 85 chars German title with #shorts", "description": "German description + hashtags" },
    "ja": { "title": "<= 85 chars Japanese title with #shorts", "description": "Japanese description + hashtags" }
  }
}`;

  let parsed;
  if (apiKey) {
    try {
      parsed = await callGeminiWithFallback(apiKey, [{ text: prompt }]);
    } catch (err) {
      if (!groqKey) throw err;
      console.warn(`Gemini text SEO failed (${err.message}); switching to Groq...`);
      parsed = await callGroqSeo(groqKey, prompt);
    }
  } else {
    parsed = await callGroqSeo(groqKey, prompt);
  }
  return buildSeoResult(parsed, buildFallbackMetadata(fileName, folderTopic, index).title);
}

export async function generateBatchTextShortsSeo(items, avoidTitles = []) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey && !groqKey) {
    throw new Error('GEMINI_API_KEY or GROQ_API_KEY is required to generate SEO titles.');
  }

  const recentAvoid = avoidTitles.slice(-25).map((t) => `- ${t}`).join('\n');
  const itemLines = items
    .map((it) => `- index=${it.index}, topic="${cleanTopicName(it.folderTopic)}", file="${it.fileName}"`)
    .join('\n');

  const prompt = `You are a YouTube Shorts SEO & viral organic growth strategist.
Generate ${items.length} COMPLETELY UNIQUE, high-CTR YouTube Shorts SEO entries for these items:
${itemLines}

Rules:
- Every title MUST be 45-70 characters, strong curiosity/emotional/value hook, ending with "#shorts" and 1 relevant niche hashtag.
- NEVER use generic patterns like "Moment #", "1 To 100", or "#1to100".
- Every title must be distinct from the others AND from these already-used titles:
${recentAvoid || '(none)'}
- Return ONLY valid JSON: { "items": [ { "index": <number>, "title": "...", "description": "2-line hook + CTA + 3-5 hashtags", "tags": ["10-15 keywords"], "category": "22", "defaultLanguage": "en", "localizations": { "es": {"title":"...","description":"..."}, "hi": {"title":"...","description":"..."}, "pt": {"title":"...","description":"..."}, "fr": {"title":"...","description":"..."}, "ar": {"title":"...","description":"..."}, "id": {"title":"...","description":"..."}, "de": {"title":"...","description":"..."}, "ja": {"title":"...","description":"..."} } } ] }`;

  let parsed;
  if (apiKey) {
    try {
      parsed = await callGeminiWithFallback(apiKey, [{ text: prompt }]);
    } catch (err) {
      if (!groqKey) throw err;
      console.warn(`Gemini batch SEO failed (${err.message}); switching to Groq...`);
      parsed = await callGroqSeo(groqKey, prompt);
    }
  } else {
    parsed = await callGroqSeo(groqKey, prompt);
  }
  const list = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
  const byIndex = new Map();
  for (const row of list) {
    if (row && row.index != null) {
      byIndex.set(Number(row.index), buildSeoResult(row, `Daily Inspiration #${row.index} #shorts`));
    }
  }
  return byIndex;
}

export async function generateGlobalShortsSeo({ filePath, mimeType, fileName, folderTopic, index }) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey && !groqKey) {
    console.error('Neither GEMINI_API_KEY nor GROQ_API_KEY is set; using fallback metadata.');
    return buildFallbackMetadata(fileName, folderTopic, index);
  }

  const cleanTopic = cleanTopicName(folderTopic);
  const seoPrompt = `You are a YouTube Shorts SEO & viral organic growth strategist.
Analyze this Short video (visuals, on-screen captions, spoken audio, and emotion) with topic hint: "${cleanTopic}" (file: "${fileName}").
Rules for maximum organic reach on YouTube Shorts:
- Title MUST be 45-70 characters, punchy curiosity/value hook based on what is actually said or shown in the video, ending with "#shorts" and 1 relevant niche hashtag (NEVER include folder numbers like "1 To 100" or "#1to100").
- Description: 2 engaging keyword-rich lines summarizing the video's core takeaway + subscribe CTA + 3 to 5 relevant trending hashtags.
- Tags: 10 to 15 high-search SEO keywords (no #).
Return ONLY valid JSON matching this schema:
{
  "title": "Curiosity-driven English title <= 70 chars ending with #shorts #niche",
  "description": "2-line keyword-rich hook + CTA + 3 to 5 hashtags",
  "tags": ["10 to 15 high-search SEO keywords without #"],
  "category": "YouTube categoryId string: 28 (Science & Tech), 27 (Education), 24 (Entertainment), 22 (People & Blogs), or 10 (Music)",
  "defaultLanguage": "en",
  "localizations": {
    "es": { "title": "<= 85 chars Spanish title with #shorts", "description": "Spanish description + hashtags" },
    "hi": { "title": "<= 85 chars Hindi title with #shorts", "description": "Hindi description + hashtags" },
    "pt": { "title": "<= 85 chars Portuguese title with #shorts", "description": "Portuguese description + hashtags" },
    "fr": { "title": "<= 85 chars French title with #shorts", "description": "French description + hashtags" },
    "ar": { "title": "<= 85 chars Arabic title with #shorts", "description": "Arabic description + hashtags" },
    "id": { "title": "<= 85 chars Indonesian title with #shorts", "description": "Indonesian description + hashtags" },
    "de": { "title": "<= 85 chars German title with #shorts", "description": "German description + hashtags" },
    "ja": { "title": "<= 85 chars Japanese title with #shorts", "description": "Japanese description + hashtags" }
  }
}`;

  let geminiFile = null;
  if (apiKey) {
    try {
      geminiFile = await uploadFileToGemini(apiKey, filePath, mimeType || 'video/mp4', fileName);
      const parsed = await callGeminiWithFallback(apiKey, [
        { file_data: { mime_type: geminiFile.mimeType || mimeType || 'video/mp4', file_uri: geminiFile.uri } },
        { text: seoPrompt },
      ]);
      return buildSeoResult(parsed, buildFallbackMetadata(fileName, folderTopic, index).title);
    } catch (err) {
      console.error(`Gemini video SEO error for ${fileName}:`, err.message);
    } finally {
      if (geminiFile?.name) {
        await deleteGeminiFile(apiKey, geminiFile.name);
      }
    }
  }

  if (groqKey) {
    try {
      console.log(`[${index}] Using Groq AI (free tier) for Shorts SEO...`);
      const groqPrompt = `${seoPrompt}\n(Note: Analyze based on topic "${cleanTopic}", filename "${fileName}", and item #${index}; make the title completely unique.)`;
      const parsed = await callGroqSeo(groqKey, groqPrompt);
      return buildSeoResult(parsed, buildFallbackMetadata(fileName, folderTopic, index).title);
    } catch (groqErr) {
      console.error(`Groq SEO error for ${fileName}:`, groqErr.message);
    }
  }

  return buildFallbackMetadata(fileName, folderTopic, index);
}
