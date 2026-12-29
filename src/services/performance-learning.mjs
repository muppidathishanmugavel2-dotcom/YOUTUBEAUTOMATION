import { isDatabaseConfigured, logActivity, query } from '../db/client.mjs';

export function deriveRuleBasedInsights(videoMetric) {
  const insights = [];
  const views = Number(videoMetric.views || 0);
  if (views < 10) {
    return insights; // Insufficient data; never fabricate insights
  }

  const avgPct = videoMetric.average_view_percentage != null ? Number(videoMetric.average_view_percentage) : null;
  const subsGained = Number(videoMetric.subscribers_gained || 0);
  const isShort = videoMetric.video_type === 'short';

  if (avgPct !== null) {
    if (isShort && avgPct >= 90) {
      insights.push({
        type: 'strong_opening_hook',
        text: `High Shorts completion (${avgPct.toFixed(1)}%). Opening hook and pacing retained viewers effectively.`,
        confidence: 0.85,
      });
    } else if (isShort && avgPct < 55) {
      insights.push({
        type: 'weak_opening_hook',
        text: `Low Shorts retention (${avgPct.toFixed(1)}%). Strengthen the first 2 seconds with a visual/verbal hook.`,
        confidence: 0.8,
      });
    } else if (!isShort && avgPct >= 45) {
      insights.push({
        type: 'good_audience_retention',
        text: `Solid long-form retention (${avgPct.toFixed(1)}%). Topic "${videoMetric.topic || 'General'}" is worth expanding.`,
        confidence: 0.82,
      });
    }
  }

  if (subsGained > 0 && subsGained / views >= 0.01) {
    insights.push({
      type: 'strong_subscriber_conversion',
      text: `Converted ${subsGained} subscribers from ${views} views (${((subsGained / views) * 100).toFixed(2)}%).`,
      confidence: 0.88,
    });
  }

  return insights;
}

export async function generatePerformanceInsightsFromDb() {
  if (!isDatabaseConfigured()) {
    return { generated: 0, message: 'DATABASE_URL not configured' };
  }

  const res = await query(`
    SELECT DISTINCT ON (y.youtube_video_id)
      y.video_id, y.youtube_video_id, y.views, y.likes, y.average_view_percentage,
      y.subscribers_gained, v.video_type, v.topic
    FROM youtube_analytics_daily y
    LEFT JOIN videos v ON v.id = y.video_id
    WHERE y.youtube_video_id <> '__CHANNEL__'
    ORDER BY y.youtube_video_id, y.report_date DESC
  `);

  let generated = 0;
  for (const row of res.rows) {
    const items = deriveRuleBasedInsights(row);
    for (const ins of items) {
      await query(
        `INSERT INTO ai_insights (video_id, insight_type, insight, confidence_score, source_metrics)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [
          row.video_id,
          ins.type,
          ins.text,
          ins.confidence,
          JSON.stringify({ views: row.views, avgPct: row.average_view_percentage, subs: row.subscribers_gained }),
        ]
      );
      generated += 1;
    }
  }

  await logActivity('insights_generated', 'ai_insights', 'batch', { generated });
  return { generated };
}

export async function recordTopicTrendUnavailable({ topic, keyword, region = 'IN', language = 'en' }) {
  if (isDatabaseConfigured()) {
    await query(
      `INSERT INTO topic_trends (topic, keyword, language, region, interest_score, trend_direction, source)
       VALUES ($1, $2, $3, $4, NULL, 'unavailable', 'unavailable')`,
      [topic, keyword, language, region]
    );
  }
  return { topic, keyword, region, language, interestScore: null, status: 'unavailable' };
}
