# Studio

The single, runnable control room for the youtube-automation-agent.

It is **dependency-free**: no SQLite, no `ffmpeg`, and **no API key** is required
for the local features. It runs anywhere Node 18+ is available, including
environments where the full studio (which needs a native `sqlite3` build) will
not boot.

> The earlier standalone `account-dashboard/` has been merged into Studio's
> **Connect** tab — run one server, not two.

## What it does

- **Connect** — direct YouTube OAuth 2.0 login (PKCE) plus the YouTube API
  client + channel-profile form. Writes the same files the rest of the project
  uses:
  - `config/credentials.json` — OAuth client + channel profile
  - `config/tokens.json` — OAuth access/refresh tokens (git-ignored)
- **Create** — turn a one-line idea into a storyboard: a local hook/shots/voice
  planner that renders Sharp shot-cards and a contact-sheet PNG you can download.
- **Skills** — the full 17-skill catalog. Local skills run now; keyed skills are
  clearly flagged "Needs API key".
- **Agents** — your 7-agent team from `team/agents.md`.
- **Automate** — a posting calendar that enforces *no two posts share the same
  hour*, plus an auto-pilot toggle and a "run one cycle now" action.
- **Inbox** — DM / comment keyword→link→reply manager (one word = one link).

## Run it

```bash
node studio/server.js
# optional port override:
PORT=3458 node studio/server.js
```

Then open the printed URL.

## First-time YouTube connection (one time)

1. In **Google Cloud Console → APIs & Services → Credentials**, create an
   **OAuth 2.0 Client ID** of type **Web application**.
2. In the Studio **Connect** tab, fill in **Client ID** + **Client secret** and save.
3. Copy the **Redirect URI** shown and add it as an authorized redirect URI in
   the same Google Cloud OAuth client.
4. Click **Connect with YouTube**, sign in, and approve.

> OAuth needs the redirect URI to be reachable by Google. On your own machine
> `http://127.0.0.1:3458/oauth/callback` works directly. Behind a preview proxy,
> point the redirect base at the preview URL and register that instead.

## Notes

- Media generation that needs an AI provider (narrated video, Shorts repurposing,
  dubbing, etc.) lights up the moment you add a provider key; an MP4 render also
  needs `ffmpeg` on the host.
- Runtime data (calendar, keywords, generated films) lives in `studio/data/` and
  `studio/projects/`, both git-ignored.
