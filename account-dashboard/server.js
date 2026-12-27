#!/usr/bin/env node
/**
 * Standalone YouTube Account Dashboard.
 *
 * A dependency-free Node.js server that lets you put your YouTube account into
 * the youtube-automation-agent project. It writes the same files the main
 * studio uses:
 *   - config/credentials.json  (youtube OAuth client + channel profile)
 *   - config/tokens.json       (OAuth access/refresh tokens after you connect)
 *
 * No database, no native modules — it runs even where `sqlite3` won't build.
 *
 * Run:  node account-dashboard/server.js
 * Then open the printed URL.
 */

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const CONFIG_DIR = path.join(ROOT, 'config');
const CREDENTIALS_PATH = path.join(CONFIG_DIR, 'credentials.json');
const TOKENS_PATH = path.join(CONFIG_DIR, 'tokens.json');
const EXAMPLE_PATH = path.join(CONFIG_DIR, 'credentials.example.json');

const PORT = Number(process.env.PORT) || 3457;
const HOST = process.env.HOST || '0.0.0.0';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YOUTUBE_API = 'https://youtube.googleapis.com/youtube/v3/channels';
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

/** In-memory OAuth sessions, keyed by a random session id (cookie). */
const sessions = new Map();

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function ensureConfig() {
  try {
    await fsp.access(CREDENTIALS_PATH);
  } catch {
    const example = await readJsonFile(EXAMPLE_PATH, {});
    await fsp.mkdir(CONFIG_DIR, { recursive: true });
    // Seed from the example so the rest of the studio finds a valid shape, but
    // keep the YouTube OAuth client + channel profile empty so the dashboard
    // honestly reports "Not configured" until the owner pastes real values.
    const seeded = { ...example };
    seeded.youtube = { client_id: '', client_secret: '', redirect_uris: [`http://127.0.0.1:${PORT}/oauth/callback`] };
    seeded.channel = seeded.channel || {};
    await fsp.writeFile(CREDENTIALS_PATH, JSON.stringify(seeded, null, 2), { mode: 0o600 });
  }
  return readJsonFile(CREDENTIALS_PATH, {});
}

async function writeCredentials(config) {
  await fsp.mkdir(CONFIG_DIR, { recursive: true });
  await fsp.writeFile(CREDENTIALS_PATH, JSON.stringify(config, null, 2), { mode: 0o600 });
}

function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function newSession() {
  const id = base64url(crypto.randomBytes(18));
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));
  sessions.set(id, { verifier, state, createdAt: Date.now() });
  // Expire sessions after 10 minutes.
  setTimeout(() => sessions.delete(id), 10 * 60 * 1000).unref();
  return { id, verifier, challenge, state };
}

/** Small promise wrapper around https.request for JSON APIs. */
function httpsJson(method, urlStr, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = body ? Buffer.from(body) : null;
    const opts = {
      method,
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: { 'User-Agent': 'yt-account-dashboard', ...headers },
    };
    if (payload) {
      opts.headers['Content-Length'] = payload.length;
    }
    const req = https.request(opts, (resp) => {
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        resolve({ status: resp.statusCode, headers: resp.headers, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function connectionStatus() {
  const config = await ensureConfig();
  const tokens = await readJsonFile(TOKENS_PATH, null);
  const yt = config.youtube || {};
  const hasClient = Boolean(yt.client_id && yt.client_secret);
  let connected = false;
  let channel = null;
  let expiresAt = null;
  if (tokens && tokens.access_token) {
    connected = true;
    channel = tokens.channel || null;
    expiresAt = tokens.expiry_date || null;
    if (expiresAt && Date.now() > expiresAt && !tokens.refresh_token) connected = false;
  }
  return {
    hasClient,
    connected,
    channel,
    expiresAt,
    clientId: hasClient ? mask(yt.client_id) : null,
    channelProfile: config.channel || {},
    redirectUri: Array.isArray(yt.redirect_uris) ? yt.redirect_uris[0] : null,
  };
}

function mask(s) {
  if (!s) return null;
  if (s.length <= 8) return '••••';
  return s.slice(0, 4) + '••••' + s.slice(-4);
}

async function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  // prevent path traversal
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await fsp.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function oauthCallbackHtml({ ok, title, detail }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title>
<style>
  body{font-family:Inter,system-ui,sans-serif;background:#101114;color:#e8eaed;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
  .card{background:#17191e;border:1px solid #262a31;border-radius:14px;padding:32px 40px;text-align:center;max-width:420px}
  h1{font-size:20px;margin:0 0 8px}
  p{color:#9aa0a6;margin:0;font-size:14px}
  .dot{width:46px;height:46px;border-radius:50%;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;font-size:24px}
  .ok{background:#1b3a2b}.bad{background:#3a1f1f}
</style></head>
<body><div class="card">
  <div class="dot ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '!'}</div>
  <h1>${title}</h1>
  <p>${detail}</p>
  <p style="margin-top:14px">You can close this window.</p>
</div>
<script>try{window.opener&&window.opener.postMessage({type:'oauth-done',ok:${ok}}, '*');}catch(e){}</script>
</body></html>`;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = u.pathname;

  try {
    // ---- API: get account + status ----
    if (pathname === '/api/account' && req.method === 'GET') {
      return json(res, 200, await connectionStatus());
    }

    // ---- API: save youtube client + channel profile ----
    if (pathname === '/api/account' && req.method === 'PUT') {
      const body = JSON.parse(await readBody(req) || '{}');
      const config = await ensureConfig();
      const yt = config.youtube || {};
      if (body.client_id !== undefined) yt.client_id = String(body.client_id).trim();
      if (body.client_secret !== undefined) yt.client_secret = String(body.client_secret).trim();
      if (body.redirect_uri !== undefined) {
        const uri = String(body.redirect_uri).trim();
        yt.redirect_uris = uri ? [uri] : yt.redirect_uris || [];
      }
      config.youtube = yt;
      const channel = config.channel || {};
      for (const key of ['channelName', 'channelDescription', 'defaultCategory', 'defaultPrivacy', 'websiteUrl', 'businessEmail']) {
        if (body[key] !== undefined) channel[key] = body[key];
      }
      config.channel = channel;
      await writeCredentials(config);
      return json(res, 200, await connectionStatus());
    }

    // ---- API: start OAuth connect ----
    if (pathname === '/api/connect/start' && req.method === 'POST') {
      const config = await ensureConfig();
      const yt = config.youtube || {};
      if (!yt.client_id || !yt.client_secret) {
        return json(res, 400, { error: 'Add your YouTube client ID and secret first, then connect.' });
      }
      const redirectUri = Array.isArray(yt.redirect_uris) && yt.redirect_uris[0]
        ? yt.redirect_uris[0]
        : `http://127.0.0.1:${PORT}/oauth/callback`;
      const sess = newSession();
      const authUrl = new URL(GOOGLE_AUTH_URL);
      authUrl.searchParams.set('client_id', yt.client_id);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', OAUTH_SCOPES);
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');
      authUrl.searchParams.set('code_challenge', sess.challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', sess.state);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': `ytad_sid=${sess.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`,
      });
      res.end(JSON.stringify({ url: authUrl.toString() }));
      return;
    }

    // ---- OAuth callback (Google redirects here) ----
    if (pathname === '/oauth/callback' && req.method === 'GET') {
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      const error = u.searchParams.get('error');
      const cookies = parseCookies(req);
      const sid = cookies.ytad_sid;
      const sess = sid ? sessions.get(sid) : null;
      sessions.delete(sid);

      if (error) {
        return res.end(oauthCallbackHtml({ ok: false, title: 'Connection cancelled', detail: error }));
      }
      if (!code || !sess || sess.state !== state) {
        return res.end(oauthCallbackHtml({ ok: false, title: 'Connection failed', detail: 'State mismatch or session expired. Try again.' }));
      }
      const config = await ensureConfig();
      const yt = config.youtube || {};
      const redirectUri = Array.isArray(yt.redirect_uris) && yt.redirect_uris[0]
        ? yt.redirect_uris[0]
        : `http://127.0.0.1:${PORT}/oauth/callback`;

      const tokenResp = await httpsJson('POST', GOOGLE_TOKEN_URL, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: yt.client_id,
          client_secret: yt.client_secret,
          code,
          code_verifier: sess.verifier,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
      });

      if (tokenResp.status !== 200 || !tokenResp.body || !tokenResp.body.access_token) {
        const detail = (tokenResp.body && (tokenResp.body.error_description || tokenResp.body.error)) || 'Token exchange failed.';
        return res.end(oauthCallbackHtml({ ok: false, title: 'Connection failed', detail }));
      }

      const t = tokenResp.body;
      const tokenDoc = {
        access_token: t.access_token,
        refresh_token: t.refresh_token || null,
        scope: t.scope,
        token_type: t.token_type,
        expiry_date: t.expires_in ? Date.now() + t.expires_in * 1000 : null,
        channel: null,
      };

      // Best-effort: fetch the connected channel title/id.
      try {
        const ch = await httpsJson('GET', `${YOUTUBE_API}?part=snippet&mine=true`, {
          headers: { Authorization: `Bearer ${t.access_token}` },
        });
        if (ch.body && Array.isArray(ch.body.items) && ch.body.items[0]) {
          const item = ch.body.items[0];
          tokenDoc.channel = { id: item.id, title: item.snippet.title };
          // Keep channel profile in sync if it was empty.
          const cfg = await ensureConfig();
          if (!cfg.channel || !cfg.channel.channelName) {
            cfg.channel = cfg.channel || {};
            cfg.channel.channelName = item.snippet.title;
            await writeCredentials(cfg);
          }
        }
      } catch { /* non-fatal */ }

      await fsp.mkdir(CONFIG_DIR, { recursive: true });
      await fsp.writeFile(TOKENS_PATH, JSON.stringify(tokenDoc, null, 2), { mode: 0o600 });
      return res.end(oauthCallbackHtml({
        ok: true,
        title: 'YouTube account connected',
        detail: tokenDoc.channel ? `Signed in as ${tokenDoc.channel.title}.` : 'Your account is linked.',
      }));
    }

    // ---- Static files ----
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    res.writeHead(405, { 'Content-Type': 'text/plain' }).end('Method not allowed');
  } catch (err) {
    json(res, 500, { error: String(err && err.message ? err.message : err) });
  }
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
  console.log(`YouTube Account Dashboard running at http://${shown}:${PORT}`);
  console.log(`Saving to: ${CREDENTIALS_PATH}`);
});
