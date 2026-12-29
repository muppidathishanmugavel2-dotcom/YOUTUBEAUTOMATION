import { getAuthClientFromEnvOrFile } from './google-auth.mjs';
import { closePool, isDatabaseConfigured } from './db/client.mjs';
import { runMigrations } from './db/migrate.mjs';
import { enforceSafeStorageLimit } from './db/storage-guard.mjs';
import { syncDriveLibrary } from './services/drive-sync.mjs';
import { syncYouTubeAnalytics } from './services/youtube-analytics.mjs';
import { generatePerformanceInsightsFromDb } from './services/performance-learning.mjs';

try {
  if (isDatabaseConfigured()) {
    await runMigrations();
  }
  const auth = getAuthClientFromEnvOrFile();
  const driveSummary = await syncDriveLibrary(auth, { maxFiles: 1000 });
  const analyticsSummary = await syncYouTubeAnalytics(auth, { daysBack: 28 });
  const insightsSummary = await generatePerformanceInsightsFromDb();
  const storageStatus = await enforceSafeStorageLimit();

  console.log(
    JSON.stringify(
      {
        driveSummary: {
          scanned: driveSummary.scanned,
          inserted: driveSummary.inserted,
          duplicates: driveSummary.duplicates,
        },
        analyticsSummary,
        insightsSummary,
        storageStatus,
      },
      null,
      2
    )
  );
} finally {
  await closePool();
}
