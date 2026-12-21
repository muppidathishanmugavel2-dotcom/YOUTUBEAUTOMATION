# Video uploader: YouTube Shorts + Instagram Reels

## Setup
1. **GitHub:** create a PRIVATE repository and upload all these files, including the `.github` folder.
2. **Google Cloud:** create a project; enable *YouTube Data API v3* and *Google Drive API*.
3. **YouTube login:** create an OAuth client (Desktop app), save it as `client_secret.json`, set the consent screen to *In production*, then run
   `pip install google-auth-oauthlib` and `python get_token.py`.
4. **Drive:** create a service account, download its JSON key, and share your video folder with its email (Viewer).
5. **Gemini:** create an API key in Google AI Studio.
6. **Instagram:** switch to a Business or Creator account and link it to a Facebook Page. Create a Meta developer app (Facebook Login) with `instagram_basic` and `instagram_content_publish`. Get the access token and Instagram user ID.
7. **GitHub secrets** (Settings > Secrets and variables > Actions):
   `DRIVE_SERVICE_ACCOUNT` (whole JSON), `DRIVE_FOLDER_ID` (end of the folder link), `GEMINI_API_KEY`, `YOUTUBE_TOKEN` (whole JSON), `IG_TOKEN`, `IG_USER_ID`.

## Test, then go live
1. Keep `dry_run: true`. Open Actions > Upload videos > Run workflow, and read the text in the log.
2. Add `logo/logo.png`.
3. Set `dry_run: false`. YouTube stays private. **Instagram posts are public immediately**, so set `platforms: [youtube]` until you are ready.
4. After YouTube approves your API audit, set `youtube_privacy: public`. Videos already uploaded stay as they are.

## Notes
- Default is 2 posts a day. Add cron lines for more.
- Videos must be directly inside the Drive folder (subfolders are skipped).
- Instagram tokens can expire (about 60 days for long-lived user tokens). Renew `IG_TOKEN` when uploads start failing.
- GitHub Actions minutes are limited on private repositories; check your usage.
- SEO: add an optional `YOUTUBE_API_KEY` secret (Google Cloud > Credentials > API key) so titles are informed by popular videos from the last 30 days.
