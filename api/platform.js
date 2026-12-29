import { getSetting, isDatabaseConfigured, logActivity, query, setSetting } from '../src/db/client.mjs';
import { getDatabaseStorageStatus } from '../src/db/storage-guard.mjs';
import { regenerateMetadataField } from '../src/services/ai-intelligence.mjs';

export default async function handler(req, res) {
  if (!isDatabaseConfigured()) {
    return res.status(200).json({
      databaseConfigured: false,
      message: 'Add DATABASE_URL (Supabase PostgreSQL) in Vercel & GitHub Secrets and run `npm run migrate` to enable full library, analytics, and settings persistence.',
    });
  }

  try {
    if (req.method === 'GET') {
      const view = String(req.query?.view || 'overview');

      if (view === 'library') {
        const search = String(req.query?.q || '').trim();
        const type = String(req.query?.type || '').trim();
        const params = [];
        const where = [];
        if (search) {
          params.push(`%${search}%`);
          where.push(`(v.file_name ILIKE $${params.length} OR v.topic ILIKE $${params.length})`);
        }
        if (type) {
          params.push(type);
          where.push(`v.video_type = $${params.length}`);
        }
        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const rowsRes = await query(
          `SELECT v.id, v.drive_file_id, v.file_name, v.video_type, v.duration_seconds, v.topic,
                  v.subtopic, v.is_duplicate, v.processing_status, v.quality_score, v.policy_status,
                  m.title AS seo_title, m.provider, m.tokens_used
           FROM videos v
           LEFT JOIN LATERAL (
             SELECT title, provider, tokens_used FROM video_metadata
             WHERE video_id = v.id AND language = 'en'
             ORDER BY generation_version DESC LIMIT 1
           ) m ON TRUE
           ${whereSql}
           ORDER BY v.updated_at DESC
           LIMIT 100`,
          params
        );
        return res.status(200).json({ databaseConfigured: true, items: rowsRes.rows });
      }

      if (view === 'analytics') {
        const [dailyRes, topVideosRes, insightsRes] = await Promise.all([
          query(
            `SELECT report_date, views, likes, comments, shares, estimated_minutes_watched,
                    average_view_duration, average_view_percentage, subscribers_gained, subscribers_lost,
                    country_data, traffic_source_data
             FROM youtube_analytics_daily
             WHERE youtube_video_id = '__CHANNEL__'
             ORDER BY report_date DESC LIMIT 30`
          ),
          query(
            `SELECT y.youtube_video_id, y.views, y.likes, y.comments, m.title, v.video_type, v.topic
             FROM youtube_analytics_daily y
             LEFT JOIN videos v ON v.id = y.video_id
             LEFT JOIN LATERAL (
               SELECT title FROM video_metadata WHERE video_id = v.id AND language = 'en'
               ORDER BY generation_version DESC LIMIT 1
             ) m ON TRUE
             WHERE y.youtube_video_id <> '__CHANNEL__'
             ORDER BY y.views DESC LIMIT 15`
          ),
          query(
            `SELECT i.insight_type, i.insight, i.confidence_score, i.created_at, v.file_name
             FROM ai_insights i
             LEFT JOIN videos v ON v.id = i.video_id
             ORDER BY i.created_at DESC LIMIT 20`
          ),
        ]);
        return res.status(200).json({
          databaseConfigured: true,
          daily: dailyRes.rows,
          topVideos: topVideosRes.rows,
          insights: insightsRes.rows,
        });
      }

      if (view === 'playlists') {
        const [plRes, taxRes] = await Promise.all([
          query('SELECT * FROM playlists ORDER BY created_at DESC LIMIT 50'),
          query('SELECT * FROM topic_taxonomy ORDER BY parent_id NULLS FIRST, name ASC'),
        ]);
        return res.status(200).json({ databaseConfigured: true, playlists: plRes.rows, taxonomy: taxRes.rows });
      }

      if (view === 'settings') {
        const [schedule, aiConfig, driveConfig, quality, storageSafety] = await Promise.all([
          getSetting('publishing_schedule', {}),
          getSetting('ai_config', {}),
          getSetting('drive_config', {}),
          getSetting('quality_thresholds', {}),
          getDatabaseStorageStatus(),
        ]);
        return res.status(200).json({
          databaseConfigured: true,
          settings: {
            publishing_schedule: schedule,
            ai_config: aiConfig,
            drive_config: driveConfig,
            quality_thresholds: quality,
            storage_safety: storageSafety,
          },
        });
      }

      if (view === 'logs') {
        const logsRes = await query('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT 60');
        return res.status(200).json({ databaseConfigured: true, logs: logsRes.rows });
      }

      return res.status(200).json({ databaseConfigured: true });
    }

    if (req.method === 'POST') {
      const requiredPin = process.env.DASHBOARD_PIN;
      if (requiredPin && req.body?.pin !== requiredPin) {
        return res.status(401).json({ error: 'Invalid dashboard PIN' });
      }

      const { action } = req.body || {};
      if (action === 'update_setting') {
        const { key, value } = req.body;
        if (!key || typeof value !== 'object') {
          return res.status(400).json({ error: 'Invalid setting key or value' });
        }
        await setSetting(key, value);
        await logActivity('setting_updated', 'application_settings', key, value);
        return res.status(200).json({ updated: true, key });
      }

      if (action === 'regenerate_field') {
        const { videoId, field, provider } = req.body;
        const vRes = await query('SELECT * FROM videos WHERE id = $1', [videoId]);
        const video = vRes.rows[0];
        if (!video) return res.status(404).json({ error: 'Video not found' });
        const mRes = await query(
          'SELECT title FROM video_metadata WHERE video_id = $1 AND language = $2 ORDER BY generation_version DESC LIMIT 1',
          [videoId, 'en']
        );
        const result = await regenerateMetadataField({
          video,
          currentTitle: mRes.rows[0]?.title || '',
          field,
          provider: provider || 'auto',
        });
        return res.status(200).json(result);
      }

      return res.status(400).json({ error: 'Unsupported action' });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Platform API error' });
  }
}
