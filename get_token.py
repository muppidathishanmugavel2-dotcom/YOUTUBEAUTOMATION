# Run once on your own computer. Needs client_secret.json from Google Cloud.
from google_auth_oauthlib.flow import InstalledAppFlow

flow = InstalledAppFlow.from_client_secrets_file(
    "client_secret.json", ["https://www.googleapis.com/auth/youtube.upload"])
creds = flow.run_local_server(port=0, access_type="offline", prompt="consent")
open("youtube_token.json", "w").write(creds.to_json())
print("Copy youtube_token.json into the GitHub secret YOUTUBE_TOKEN")
