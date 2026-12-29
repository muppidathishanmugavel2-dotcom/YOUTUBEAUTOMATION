import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyVideoFormat } from '../src/services/ai-intelligence.mjs';
import { evaluateVideoQualityAndPolicy } from '../src/services/quality-guard.mjs';
import { buildSrtFromSegments, formatSrtTimestamp, validateSrtTimestamps } from '../src/services/subtitles.mjs';
import { selectDiverseBatch } from '../src/services/smart-scheduler.mjs';
import { deriveRuleBasedInsights } from '../src/services/performance-learning.mjs';
import { pickUploadLocation } from '../src/youtube-upload.mjs';

test('classifyVideoFormat detects Short, Long-form, and Invalid media', () => {
  assert.equal(classifyVideoFormat({ duration: 45, width: 1080, height: 1920 }).videoType, 'short');
  assert.equal(classifyVideoFormat({ duration: 150, width: 1080, height: 1080 }).videoType, 'short');
  assert.equal(classifyVideoFormat({ duration: 185, width: 1080, height: 1920 }).videoType, 'long_form');
  assert.equal(classifyVideoFormat({ duration: 45, width: 1920, height: 1080 }).videoType, 'long_form');
  assert.equal(classifyVideoFormat(null).videoType, 'invalid');
});

test('evaluateVideoQualityAndPolicy blocks duplicates and flags repeated titles', () => {
  const dup = evaluateVideoQualityAndPolicy({
    video: { is_duplicate: true, video_type: 'short' },
    metadata: { title: 'Unique Title Here', description: 'Valid description over thirty characters long.', tags: ['a', 'b', 'c'] },
  });
  assert.equal(dup.policyStatus, 'blocked');
  assert.ok(dup.policyFlags.includes('exact_duplicate_file'));

  const repeated = evaluateVideoQualityAndPolicy({
    video: { is_duplicate: false, video_type: 'short' },
    metadata: { title: 'Same Title', description: 'Valid description over thirty characters long.', tags: ['a', 'b', 'c'] },
    existingTitles: ['same title'],
  });
  assert.ok(repeated.policyFlags.includes('repeated_title'));

  const good = evaluateVideoQualityAndPolicy({
    video: { is_duplicate: false, video_type: 'short' },
    metadata: {
      title: 'How Black Holes Warp Time Forever #shorts #space',
      description: 'Explore how gravity bends spacetime near event horizons.',
      tags: ['space', 'black hole', 'physics', 'shorts'],
    },
  });
  assert.equal(good.policyStatus, 'ready');
  assert.equal(good.qualityScore, 100);
});

test('subtitles formatting and timestamp validation', () => {
  assert.equal(formatSrtTimestamp(65.25), '00:01:05,250');
  const srt = buildSrtFromSegments([
    { start: 0, end: 2.5, text: 'Hello world' },
    { start: 2.5, end: 5, text: 'Welcome to Insight To Knowledge' },
  ]);
  const valid = validateSrtTimestamps(srt);
  assert.equal(valid.valid, true);
  assert.equal(valid.cueCount, 2);

  const invalid = validateSrtTimestamps('1\n00:00:05,000 --> 00:00:02,000\nBad\n');
  assert.equal(invalid.valid, false);
});

test('selectDiverseBatch mixes topics rather than picking one topic', () => {
  const candidates = [
    { id: 1, topic: 'Science', quality_score: 90 },
    { id: 2, topic: 'Science', quality_score: 85 },
    { id: 3, topic: 'AI', quality_score: 80 },
    { id: 4, topic: 'Nature', quality_score: 75 },
    { id: 5, topic: 'Motivation', quality_score: 70 },
  ];
  const picked = selectDiverseBatch(candidates, 4);
  const topics = new Set(picked.map((p) => p.topic));
  assert.equal(topics.size, 4);
});

test('deriveRuleBasedInsights respects minimum data threshold', () => {
  assert.equal(deriveRuleBasedInsights({ views: 3, average_view_percentage: 100, video_type: 'short' }).length, 0);
  const strong = deriveRuleBasedInsights({ views: 500, average_view_percentage: 95, subscribers_gained: 10, video_type: 'short' });
  assert.ok(strong.some((i) => i.type === 'strong_opening_hook'));
  assert.ok(strong.some((i) => i.type === 'strong_subscriber_conversion'));
});

test('pickUploadLocation rotates India and worldwide locations', () => {
  const locs = new Set([0, 1, 2, 3].map((i) => pickUploadLocation(i).label));
  assert.equal(locs.size, 4);
});
