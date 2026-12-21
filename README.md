# YouTube Shorts Cloud Scheduler (Google Drive + GitHub Actions + Vercel)

Fully cloud-hosted automation that watches your **Google Drive** folders, uses **Gemini AI** to generate viral Shorts SEO titles, descriptions, hashtags, tags, and **8-language translations**, and schedules **1 Short per day at 4:00 PM IST** on YouTube — running 24/7 even when your computer is off.

## Architecture
- **Google Drive:** Stores all your Shorts folders inside `YouTube Shorts Queue` and moves completed files to `YouTube Shorts Uploaded` (with `upload-history.json`).
- **GitHub Actions (`.github/workflows/daily-upload.yml`):** Runs daily at 4:00 PM IST (`10:30 UTC`), streams up to `BATCH_SIZE` (default `10`) videos/day from Drive → Gemini → YouTube.
- **Vercel (`public/index.html`, `api/status.js`, `api/trigger.js`):** Hosts your live web dashboard showing Drive queue counts, scheduled history, and a **Run Upload Batch Now** button.

## One-Time Cloud Setup

### 1. Google Cloud Console (Fix 7-day token expiry + enable Drive API)
1. Open [Google Cloud Console](https://console.cloud.google.com/) and select your project.
2. Enable **Google Drive API** (*APIs & Services → Library → Google Drive API → Enable*).
3. Go to **Google Auth platform → Audience** and click **Publish app** (switch from *Testing* to *In production*).
   > **Important:** Apps left in *Testing* mode expire OAuth refresh tokens every **7 days**. Switching to *In production* prevents the 7-day token expiration.

### 2. Get a Free Gemini API Key
1. Open [Google AI Studio](https://aistudio.google.com/apikey) and create a free API key (`GEMINI_API_KEY`).

### 3. Generate Your Cloud OAuth Token (Run Once Locally)
```bash
npm install
npm run auth
```
Sign in with your `@InsightToKnowledge` Google account (if warned "Google hasn't verified this app", click **Advanced → Go to ...**). The terminal will print your secrets:
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REFRESH_TOKEN`
- `DRIVE_QUEUE_FOLDER_ID`
- `DRIVE_UPLOADED_FOLDER_ID`

### 4. Push to GitHub & Add Secrets
1. Create a **private** GitHub repository and push this folder (`main` branch).
2. In GitHub repo **Settings → Secrets and variables → Actions**, add these **Repository secrets**:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `GOOGLE_REFRESH_TOKEN`
   - `GEMINI_API_KEY`
   - `DRIVE_QUEUE_FOLDER_ID`
   - `DRIVE_UPLOADED_FOLDER_ID`

### 5. Deploy Dashboard to Vercel
1. Go to [vercel.com](https://vercel.com), click **Add New → Project**, and import your GitHub repo.
2. Add the same Environment Variables in Vercel:
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `DRIVE_QUEUE_FOLDER_ID`, `DRIVE_UPLOADED_FOLDER_ID`
   - Optional (for the "Run Now" button): `GITHUB_TOKEN` (fine-grained PAT with *Actions: Read & write*), `GITHUB_OWNER`, `GITHUB_REPO`, `DASHBOARD_PIN`
3. Deploy!

### 6. Upload Your 3,000+ Shorts to Google Drive
Upload all your folders (`1360+ Motivational Reels`, `500+ AI Reels`, `Art & Craft`, `Space Content`, etc.) into **`YouTube Shorts Queue`** in Google Drive. GitHub Actions will automatically inspect, translate, SEO-optimize, and schedule up to 10/day (1 per future day at 4:00 PM IST).
