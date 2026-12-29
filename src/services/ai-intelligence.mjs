import { callGeminiWithFallback, callGroqSeo, cleanTopicName } from '../gemini-seo.mjs';
import { isDatabaseConfigured, logActivity, query } from '../db/client.mjs';

export const SUPPORTED_LANGUAGES = [
  'en', 'ta', 'hi', 'ml', 'te', 'kn', 'bn', 'mr', 'gu', 'pa', 'or', 'as', 'ur',
];

export function classifyVideoFormat(probeInfo) {
  if (!probeInfo || !probeInfo.duration || probeInfo.duration <= 0 || !probeInfo.width || !probeInfo.height) {
    return { videoType: 'invalid', aspectRatio: 'unknown', orientation: 'unknown' };
  }
  const { duration, width, height } = probeInfo;
  const isVerticalOrSquare = height >= width;
  const orientation = width > height ? 'landscape' : width < height ? 'portrait' : 'square';

  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(width, height) || 1;
  const aspectRatio = `${Math.round(width / d)}:${Math.round(height / d)}`;

  // YouTube Shorts eligibility: square or vertical up to 3 minutes (180s)
  if (isVerticalOrSquare && duration <= 180) {
    return { videoType: 'short', aspectRatio, orientation };
  }
  return { videoType: 'long_form', aspectRatio, orientation };
}

async function runAiJsonPrompt(prompt, { provider = 'auto' } = {}) {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();

  if (provider === 'groq') {
    if (!groqKey) throw new Error('GROQ_API_KEY is not configured');
    const data = await callGroqSeo(groqKey, prompt);
    return { data, providerUsed: 'groq', tokens: Number(data?._usageTokens || 0) };
  }

  if (provider === 'gemini') {
    if (!geminiKey) throw new Error('GEMINI_API_KEY is not configured');
    const data = await callGeminiWithFallback(geminiKey, [{ text: prompt }]);
    return { data, providerUsed: 'gemini', tokens: Number(data?._usageTokens || 0) };
  }

  // auto: Gemini primary -> Groq secondary
  if (geminiKey) {
    try {
      const data = await callGeminiWithFallback(geminiKey, [{ text: prompt }]);
      return { data, providerUsed: 'gemini', tokens: Number(data?._usageTokens || 0) };
    } catch (err) {
      if (!groqKey) throw err;
    }
  }
  if (groqKey) {
    const data = await callGroqSeo(groqKey, prompt);
    return { data, providerUsed: 'groq', tokens: Number(data?._usageTokens || 0) };
  }
  throw new Error('Neither GEMINI_API_KEY nor GROQ_API_KEY is configured');
}

export async function generateAdvancedVideoSeo({
  video,
  transcript = '',
  targetLanguages = ['en', 'ta', 'hi', 'ml', 'te', 'kn'],
  provider = 'auto',
}) {
  const topicHint = cleanTopicName(video.topic || video.relative_path || video.file_name);
  const langs = targetLanguages.filter((l) => SUPPORTED_LANGUAGES.includes(l) && l !== 'en');

  const prompt = `You are a YouTube organic growth, classification, and multilingual SEO expert.
Analyze this video metadata and return ONLY valid JSON:
- File name: "${video.file_name}"
- Folder/topic hint: "${topicHint}"
- Format: "${video.video_type || 'short'}" (${video.duration_seconds || 0}s, ${video.aspect_ratio || '9:16'})
- Transcript/notes: "${String(transcript || '').slice(0, 1500)}"

Rules:
- Accurate, natural language. NO keyword stuffing, NO misleading clickbait, NO invented facts.
- Leave location_suggestion null for general educational/animated videos unless explicit geographic evidence exists.
- Include localizations for: ${langs.join(', ') || 'none'}.

Required JSON schema:
{
  "classification": {
    "main_topic": "Science | Nature | Education | Technology | Motivation | Other",
    "subtopic": "Specific subtopic e.g. Space, Artificial Intelligence, Mindset",
    "category": "Broad category",
    "video_language": "en",
    "target_audience": "e.g. Students, Tech enthusiasts, Professionals",
    "educational_or_entertainment": "educational | entertainment | both",
    "evergreen_or_seasonal": "evergreen | seasonal"
  },
  "title": "Primary SEO title <= 75 chars",
  "alternative_titles": ["alt 1", "alt 2", "alt 3"],
  "primary_keyword": "main search keyword",
  "secondary_keywords": ["kw1", "kw2", "kw3", "kw4", "kw5"],
  "long_tail_keywords": ["lt1", "lt2", "lt3", "lt4", "lt5"],
  "search_intent": "informational | educational | inspirational | tutorial",
  "description": "Engaging natural description with clear summary + CTA",
  "hashtags": ["#shorts", "#topic", "#learning"],
  "tags": ["tag1", "tag2", "tag3", "tag4", "tag5", "tag6", "tag7", "tag8"],
  "category_id": "22",
  "suggested_playlist": "Playlist title matching taxonomy",
  "related_videos": ["Suggested follow-up video topic 1", "Topic 2"],
  "suggested_audience": "Target viewer persona",
  "location_suggestion": null,
  "suggested_thumbnail_text": "3-4 word punchy text",
  "thumbnail_prompt": "Clean visual prompt matching the actual video subject",
  "suggested_pinned_comment": "Question to spark comments",
  "quality_score": 85,
  "localizations": {
    "ta": { "title": "...", "description": "..." }
  }
}`;

  const { data, providerUsed, tokens } = await runAiJsonPrompt(prompt, { provider });

  if (isDatabaseConfigured() && video.id) {
    const cls = data.classification || {};
    await query(
      `UPDATE videos SET
         topic = COALESCE($2, topic),
         subtopic = COALESCE($3, subtopic),
         category = COALESCE($4, category),
         original_language = COALESCE($5, original_language),
         target_audience = COALESCE($6, target_audience),
         search_intent = COALESCE($7, search_intent),
         evergreen_or_seasonal = COALESCE($8, evergreen_or_seasonal),
         quality_score = GREATEST(quality_score, $9),
         processing_status = 'classified',
         updated_at = NOW()
       WHERE id = $1`,
      [
        video.id,
        cls.main_topic || null,
        cls.subtopic || null,
        cls.category || null,
        cls.video_language || 'en',
        cls.target_audience || data.suggested_audience || null,
        data.search_intent || null,
        cls.evergreen_or_seasonal || 'evergreen',
        Number(data.quality_score || 75),
      ]
    );

    const verRes = await query(
      'SELECT COALESCE(MAX(generation_version), 0) + 1 AS next_ver FROM video_metadata WHERE video_id = $1 AND language = $2',
      [video.id, 'en']
    );
    const nextVer = Number(verRes.rows[0]?.next_ver || 1);

    await query(
      `INSERT INTO video_metadata (
         video_id, language, title, alternative_titles, description, primary_keyword,
         secondary_keywords, long_tail_keywords, search_intent, hashtags, tags, category_id,
         suggested_playlist, related_videos, suggested_audience, location_suggestion,
         suggested_thumbnail_text, thumbnail_prompt, suggested_pinned_comment,
         quality_score, provider, tokens_used, generation_version
       ) VALUES (
         $1, 'en', $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8, $9::jsonb, $10::jsonb, $11,
         $12, $13::jsonb, $14, $15::jsonb, $16, $17, $18, $19, $20, $21, $22
       )`,
      [
        video.id,
        String(data.title || video.file_name).slice(0, 100),
        JSON.stringify(data.alternative_titles || []),
        String(data.description || ''),
        data.primary_keyword || '',
        JSON.stringify(data.secondary_keywords || []),
        JSON.stringify(data.long_tail_keywords || []),
        data.search_intent || 'educational',
        JSON.stringify(data.hashtags || []),
        JSON.stringify(data.tags || []),
        String(data.category_id || '22'),
        data.suggested_playlist || cls.subtopic || cls.main_topic || '',
        JSON.stringify(data.related_videos || []),
        data.suggested_audience || '',
        data.location_suggestion ? JSON.stringify(data.location_suggestion) : null,
        data.suggested_thumbnail_text || '',
        data.thumbnail_prompt || '',
        data.suggested_pinned_comment || '',
        Number(data.quality_score || 75),
        providerUsed,
        tokens,
        nextVer,
      ]
    );

    if (data.localizations && typeof data.localizations === 'object') {
      for (const [lang, loc] of Object.entries(data.localizations)) {
        if (!loc?.title) continue;
        await query(
          `INSERT INTO video_metadata (
             video_id, language, title, description, provider, generation_version
           ) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (video_id, language, generation_version) DO NOTHING`,
          [video.id, lang, String(loc.title).slice(0, 100), String(loc.description || ''), providerUsed, nextVer]
        );
      }
    }

    await logActivity('ai_metadata_generated', 'videos', video.id, {
      provider: providerUsed,
      tokens,
      languages: Object.keys(data.localizations || {}),
    });
  }

  return { metadata: data, providerUsed, tokens };
}

export async function regenerateMetadataField({ video, currentTitle, field, provider = 'auto' }) {
  const allowed = new Set([
    'title',
    'description',
    'hashtags',
    'tags',
    'thumbnail_prompt',
    'suggested_thumbnail_text',
    'suggested_pinned_comment',
  ]);
  if (!allowed.has(field)) {
    throw new Error(`Unsupported field regeneration: ${field}`);
  }

  const prompt = `Regenerate ONLY the "${field}" field for this YouTube video.
Video: "${video.file_name}", Topic: "${video.topic || ''}", Current Title: "${currentTitle || ''}".
Return ONLY valid JSON: { "${field}": <new value> }`;

  const { data, providerUsed, tokens } = await runAiJsonPrompt(prompt, { provider });
  return { field, value: data[field], providerUsed, tokens };
}
