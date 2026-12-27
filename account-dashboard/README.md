# YouTube Account Dashboard

A small, dependency-free web dashboard to **put your YouTube account** into the
youtube-automation-agent project. It writes the same files the main studio uses,
so the rest of the pipeline (publisher, movie-maker, etc.) can pick them up:

- `config/credentials.json` — the YouTube OAuth client + your channel profile
- `config/tokens.json` — the OAuth access/refresh tokens after you connect

Both files are already listed in `.gitignore`, so your secrets never get committed.

## Why a separate dashboard?

The full studio dashboard needs a SQLite database, whose native module will not
build in every environment. This dashboard uses only Node.js built-ins, so it
runs anywhere Node 18+ is available — no `npm install`, no native compiles.

## Run it

```bash
node account-dashboard/server.js
# or pick a port:
PORT=3457 node account-dashboard/server.js
```

Then open the printed URL.

## First-time setup (one time)

1. In **Google Cloud Console → APIs & Services → Credentials**, create an
   **OAuth 2.0 Client ID** of type **Web application**.
2. In this dashboard, fill in **Client ID** and **Client secret** (section 2)
   and save.
3. Copy the **Redirect URI** shown under the field and add it as an authorized
   redirect URI in the same Google Cloud OAuth client.
4. Click **Connect with YouTube**, sign in, and approve.
5. (Optional) Fill in your **Channel profile** (section 3) and save.

Done — your YouTube account is now configured for the agent.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/account` | Current config + connection status |
| PUT | `/api/account` | Save YouTube client + channel profile |
| POST | `/api/connect/start` | Begin OAuth (returns auth URL) |
| GET | `/oauth/callback` | Google redirect target (token exchange) |
