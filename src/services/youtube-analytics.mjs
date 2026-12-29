import { google } from 'googleapis';
import { isDatabaseConfigured, logActivity, query } from '../db/client.mjs';

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

export async function syncYouTubeAnalytics(auth, { daysBack = 28 } = {}) {
  const youtube = google.youtube({ version: 'v3', auth });
  const youtubeAnalytics = google.youtubeAnalytics({ version: 'v2', auth });

  const endDate = new Date();
  const startDate = new Date(endDate.getTime() - daysBack * 24 * 60 * 60 * 1000);
  const startStr = formatDate(startDate);
  const endStr = formatDate(endDate);

  const summary = {
    startDate: startStr,
    endDate: endStr,
    publicStatsUpdated: 0,
    analyticsRowsSynced: 0,
    analyticsScopeAvailable: true,
    warning: null,
  };

  if (!isDatabaseConfigured()) {
    summary.warning = 'DATABASE_URL not configured; skipping DB analytics persistence.';
    return summary;
  }

  // 1. Refresh public statistics via YouTube Data API videos.list
  const qRes = await query(
    `SELECT pq.video_id, pq.youtube_video_id
     FROM publishing_queue pq
     WHERE pq.youtube_video_id IS NOT NULL
     ORDER BY pq.created_at DESC
     LIMIT 100`
  );

  const ytIds = qRes.rows.map((r) => r.youtube_video_id).filter(Boolean);
  const videoIdMap = new Map(qRes.rows.map((r) => [r.youtube_video_id, r.video_id]));

  for (let i = 0; i < ytIds.length; i += 50) {
    const chunk = ytIds.slice(i, i + 50);
    const vRes = await youtube.videos.list({ part: ['statistics'], id: chunk });
    for (const v of vRes.data.items || []) {
      const stats = v.statistics || {};
      await query(
        `INSERT INTO youtube_analytics_daily (
           video_id, youtube_video_id, report_date, interval_type, views, likes, comments
         ) VALUES ($1, $2, $3, 'lifetime', $4, $5, $6)
         ON CONFLICT (youtube_video_id, report_date, interval_type) DO UPDATE SET
           views = EXCLUDED.views,
           likes = EXCLUDED.likes,
           comments = EXCLUDED.comments`,
        [
          videoIdMap.get(v.id) || null,
          v.id,
          endStr,
          Number(stats.viewCount || 0),
          Number(stats.likeCount || 0),
          Number(stats.commentCount || 0),
        ]
      );
      summary.publicStatsUpdated += 1;
    }
  }

  // 2. Query YouTube Analytics API reports.query for retention, watch time & subscriber growth
  try {
    const reportRes = await youtubeAnalytics.reports.query({
      ids: 'channel==MINE',
      startDate: startStr,
      endDate: endStr,
      metrics:
        'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares',
      dimensions: 'day',
      sort: 'day',
    });

    const cols = (reportRes.data.columnHeaders || []).map((c) => c.name);
    for (const row of reportRes.data.rows || []) {
      const rec = Object.fromEntries(cols.map((c, idx) => [c, row[idx]]));
      await query(
        `INSERT INTO youtube_analytics_daily (
           youtube_video_id, report_date, interval_type, views, likes, comments, shares,
           estimated_minutes_watched, average_view_duration, average_view_percentage,
           subscribers_gained, subscribers_lost
         ) VALUES ('__CHANNEL__', $1, 'daily', $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (youtube_video_id, report_date, interval_type) DO UPDATE SET
           views = EXCLUDED.views,
           likes = EXCLUDED.likes,
           comments = EXCLUDED.comments,
           shares = EXCLUDED.shares,
           estimated_minutes_watched = EXCLUDED.estimated_minutes_watched,
           average_view_duration = EXCLUDED.average_view_duration,
           average_view_percentage = EXCLUDED.average_view_percentage,
           subscribers_gained = EXCLUDED.subscribers_gained,
           subscribers_lost = EXCLUDED.subscribers_lost`,
        [
          rec.day,
          Number(rec.views || 0),
          Number(rec.likes || 0),
          Number(rec.comments || 0),
          Number(rec.shares || 0),
          rec.estimatedMinutesWatched != null ? Number(rec.estimatedMinutesWatched) : null,
          rec.averageViewDuration != null ? Number(rec.averageViewDuration) : null,
          rec.averageViewPercentage != null ? Number(rec.averageViewPercentage) : null,
          Number(rec.subscribersGained || 0),
          Number(rec.subscribersLost || 0),
        ]
      );
      summary.analyticsRowsSynced += 1;
    }

    // 3. Top countries & traffic sources
    const [countryRes, trafficRes] = await Promise.all([
      youtubeAnalytics.reports
        .query({
          ids: 'channel==MINE',
          startDate: startStr,
          endDate: endStr,
          metrics: 'views,estimatedMinutesWatched',
          dimensions: 'country',
          sort: '-views',
          maxResults: 15,
        })
        .catch(() => null),
      youtubeAnalytics.reports
        .query({
          ids: 'channel==MINE',
          startDate: startStr,
          endDate: endStr,
          metrics: 'views,estimatedMinutesWatched',
          dimensions: 'insightTrafficSourceType',
          sort: '-views',
        })
        .catch(() => null),
    ]);

    if (countryRes?.data?.rows || trafficRes?.data?.rows) {
      await query(
        `UPDATE youtube_analytics_daily
         SET country_data = $2::jsonb, traffic_source_data = $3::jsonb
         WHERE youtube_video_id = '__CHANNEL__' AND report_date = $1 AND interval_type = 'daily'`,
        [
          endStr,
          JSON.stringify(countryRes?.data?.rows || []),
          JSON.stringify(trafficRes?.data?.rows || []),
        ]
      );
    }
  } catch (err) {
    summary.analyticsScopeAvailable = false;
    summary.warning =
      /insufficient|permission|forbidden|403/i.test(err.message || '')
        ? 'Re-run `npm run auth` to grant yt-analytics.readonly scope for retention & watch-time reports.'
        : err.message;
  }

  await logActivity('analytics_sync', 'youtube', 'channel', summary);
  return summary;
}
