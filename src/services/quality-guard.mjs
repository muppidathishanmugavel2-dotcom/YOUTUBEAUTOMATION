const CLICKBAIT_RE = /\b(100% guaranteed|free money instant|miracle cure|you won't believe what happened next)\b/i;

export function evaluateVideoQualityAndPolicy({
  video = {},
  metadata = {},
  existingTitles = [],
  minQualityScore = 50,
}) {
  const flags = [];
  let score = 100;

  if (video.is_duplicate) {
    flags.push('exact_duplicate_file');
    score -= 60;
  }

  if (video.video_type === 'invalid') {
    flags.push('invalid_or_unsupported_media');
    score -= 80;
  }

  const title = String(metadata.title || '').trim();
  if (!title || title.length < 15) {
    flags.push('missing_or_short_title');
    score -= 25;
  }

  const normalizedTitle = title.toLowerCase();
  if (normalizedTitle && existingTitles.some((t) => String(t).trim().toLowerCase() === normalizedTitle)) {
    flags.push('repeated_title');
    score -= 35;
  }

  const desc = String(metadata.description || '').trim();
  if (!desc || desc.length < 30) {
    flags.push('missing_or_thin_description');
    score -= 15;
  }

  if (CLICKBAIT_RE.test(title) || CLICKBAIT_RE.test(desc)) {
    flags.push('potential_misleading_clickbait');
    score -= 25;
  }

  if (/moment #\d+|#1to100/i.test(title)) {
    flags.push('repetitive_template_title');
    score -= 30;
  }

  if (!Array.isArray(metadata.tags) || metadata.tags.length < 3) {
    flags.push('insufficient_seo_tags');
    score -= 10;
  }

  const finalScore = Math.max(0, Math.min(100, score));
  let policyStatus = 'ready';
  if (video.is_duplicate || video.video_type === 'invalid') {
    policyStatus = 'blocked';
  } else if (finalScore < minQualityScore || flags.length >= 2) {
    policyStatus = 'needs_review';
  }

  return {
    qualityScore: finalScore,
    policyStatus,
    policyFlags: flags,
    requiresManualReview: policyStatus !== 'ready',
  };
}
