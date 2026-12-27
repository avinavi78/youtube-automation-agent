#!/usr/bin/env node
/**
 * Studio — a runnable, key-free control room for the youtube-automation-agent.
 *
 * Built to run anywhere Node 18+ works, with NO native modules (no sqlite3,
 * no ffmpeg) and NO API keys required for the local features:
 *   - Direct YouTube login (OAuth 2.0 PKCE)  -> config/tokens.json
 *   - Idea -> storyboard (local generator + Sharp-rendered shot cards)
 *   - Every-skill catalog (local ones run, keyed ones are clearly flagged)
 *   - 7-agent team viewer
 *   - Local automation calendar (no two posts share the same hour)
 *   - DM / keyword inbox manager
 *
 * It shares config/credentials.json + config/tokens.json with the rest of the
 * project, so connecting here connects the whole pipeline.
 *
 * Run:  node studio/server.js   (PORT env overrides, default 3458)
 */

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const PROJECTS_DIR = path.join(__dirname, 'projects');
const CONFIG_DIR = path.join(ROOT, 'config');
const CREDENTIALS_PATH = path.join(CONFIG_DIR, 'credentials.json');
const TOKENS_PATH = path.join(CONFIG_DIR, 'tokens.json');
const AGENTS_PATH = path.join(ROOT, 'team', 'agents.md');
const EXAMPLE_PATH = path.join(CONFIG_DIR, 'credentials.example.json');

const PORT = Number(process.env.PORT) || 3458;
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
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

const sessions = new Map();

/* ---------------- helpers ---------------- */
function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}
function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Payload too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJsonFile(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJsonFile(file, obj) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(obj, null, 2), { mode: 0o600 });
}
function base64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function mask(s) { if (!s) return null; if (s.length <= 8) return '••••'; return s.slice(0, 4) + '••••' + s.slice(-4); }
function parseCookies(req) { const out = {}; for (const part of (req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } return out; }

/* ---------------- credentials / OAuth (shared with account-dashboard) ---------------- */
async function ensureConfig() {
  try { await fsp.access(CREDENTIALS_PATH); }
  catch {
    const example = await readJsonFile(EXAMPLE_PATH, {});
    await fsp.mkdir(CONFIG_DIR, { recursive: true });
    const seeded = { ...example };
    seeded.youtube = { client_id: '', client_secret: '', redirect_uris: [`http://127.0.0.1:${PORT}/oauth/callback`] };
    seeded.channel = seeded.channel || {};
    await fsp.writeFile(CREDENTIALS_PATH, JSON.stringify(seeded, null, 2), { mode: 0o600 });
  }
  return readJsonFile(CREDENTIALS_PATH, {});
}
function newSession() {
  const id = base64url(crypto.randomBytes(18));
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));
  sessions.set(id, { verifier, state, createdAt: Date.now() });
  setTimeout(() => sessions.delete(id), 10 * 60 * 1000).unref();
  return { id, verifier, challenge, state };
}
function httpsJson(method, urlStr, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = body ? Buffer.from(body) : null;
    const req = https.request({
      method, hostname: u.hostname, path: u.pathname + u.search,
      headers: { 'User-Agent': 'yt-studio', ...headers },
    }, (resp) => {
      const chunks = []; resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let p = null; try { p = text ? JSON.parse(text) : null; } catch { p = text; } resolve({ status: resp.statusCode, body: p }); });
    });
    req.on('error', reject);
    if (payload) { req.setHeader('Content-Length', payload.length); req.write(payload); }
    req.end();
  });
}
async function connectionStatus() {
  const config = await ensureConfig();
  const tokens = await readJsonFile(TOKENS_PATH, null);
  const yt = config.youtube || {};
  const hasClient = Boolean(yt.client_id && yt.client_secret);
  let connected = false, channel = null, expiresAt = null;
  if (tokens && tokens.access_token) {
    connected = true; channel = tokens.channel || null; expiresAt = tokens.expiry_date || null;
    if (expiresAt && Date.now() > expiresAt && !tokens.refresh_token) connected = false;
  }
  return {
    hasClient, connected, channel, expiresAt,
    clientId: hasClient ? mask(yt.client_id) : null,
    channelProfile: config.channel || {},
    redirectUri: Array.isArray(yt.redirect_uris) ? yt.redirect_uris[0] : null,
  };
}
function oauthCallbackHtml({ ok, title, detail }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:Inter,system-ui,sans-serif;background:#101114;color:#e8eaed;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#17191e;border:1px solid #262a31;border-radius:14px;padding:32px 40px;text-align:center;max-width:420px}
h1{font-size:20px;margin:0 0 8px}p{color:#9aa0a6;margin:0;font-size:14px}.dot{width:46px;height:46px;border-radius:50%;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;font-size:24px}.ok{background:#1b3a2b}.bad{background:#3a1f1f}</style></head>
<body><div class="card"><div class="dot ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '!'}</div><h1>${title}</h1><p>${detail}</p><p style="margin-top:14px">You can close this window.</p></div>
<script>try{window.opener&&window.opener.postMessage({type:'oauth-done',ok:${ok}},'*');}catch(e){}</script></body></html>`;
}

/* ---------------- skills catalog (every skill, local vs keyed) ---------------- */
const SKILLS = [
  { id: 'repo-video', name: 'Repo / Blog → Video + 3 Shorts', tag: 'key', desc: 'Turn a GitHub repo, article or URL into a narrated video and vertical Shorts.' },
  { id: 'recipes', name: 'Viral Channel Recipes', tag: 'local', desc: 'Apply reusable recipes: faceless-history, ai-tech-digest, storytime-shorts, github-repo-explainer, quiz-did-you-know.' },
  { id: 'outlier', name: 'Outlier Radar', tag: 'key', desc: 'Mine competitor outliers and audience-requested ideas, scored for opportunity.' },
  { id: 'shorts', name: 'Kinetic Shorts & Export Pack', tag: 'local', desc: 'Propose captioned Shorts and build YouTube / TikTok / Reels / X / LinkedIn packs (text + metadata).' },
  { id: 'receipt', name: 'Run Receipt', tag: 'local', desc: 'Generate a shareable, truthful receipt: duration, cost, model and verification stats.' },
  { id: 'storyboard', name: 'Local Storyboards', tag: 'local', desc: 'Render a silent MP4 / image storyboard from plain-text shots — no API key needed.' },
  { id: 'review', name: 'Review Script Before Production', tag: 'key', desc: 'Edit narration, check source notes, then approve and render.' },
  { id: 'repair', name: 'Scene Repair Studio', tag: 'key', desc: 'Replace a visual, regenerate a line, or rebuild a single scene.' },
  { id: 'repurpose', name: 'Shorts Repurposing', tag: 'key', desc: 'Cut a long video into vertical clips with captions (needs source video + ffmpeg).' },
  { id: 'localize', name: 'Localization & Dubbing', tag: 'key', desc: 'Subtitles and dubbed audio in other languages.' },
  { id: 'captions', name: 'Kinetic Captions', tag: 'key', desc: 'Animated, auto-ducked captions burned onto the video.' },
  { id: 'strategy', name: 'Channel Strategy & Calendar', tag: 'local', desc: 'Plan a channel, keep a content calendar, and learn from retention data.' },
  { id: 'engagement', name: 'Audience Engagement Studio', tag: 'key', desc: 'Draft replies and surface comments/DMs worth answering.' },
  { id: 'evidence', name: 'Evidence Desk', tag: 'local', desc: 'Attach source notes and rights/disclosure flags to claims.' },
  { id: 'preflight', name: 'Discoverability Preflight', tag: 'local', desc: 'Check title/thumbnail/SEO before publishing.' },
  { id: 'learning', name: 'Learning Loop', tag: 'key', desc: 'Feed retention data back into future topic and hook choices.' },
  { id: 'roi', name: 'Outcome & ROI Studio', tag: 'key', desc: 'Measure views, watch-time and conversions against effort.' },
];

/* ---------------- agents parser (team/agents.md) ---------------- */
async function parseAgents() {
  const text = await fsp.readFile(AGENTS_PATH, 'utf8').catch(() => '');
  const blocks = text.split(/^---\s*$/m).map((b) => b.trim()).filter(Boolean);
  const agents = [];
  for (const block of blocks) {
    const nameM = block.match(/^name:\s*(.+)$/m);
    const descM = block.match(/^description:\s*([\s\S]*?)(?:\nskills:|$)/m);
    const skillsM = block.match(/^skills:\s*\n((?:\s*-\s*.+\n?)+)/m);
    const proseM = block.match(/\n---\s*\n([\s\S]*)$/);
    if (!nameM) continue;
    const skills = skillsM ? skillsM[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean) : [];
    agents.push({
      name: nameM[1].trim(),
      description: descM ? descM[1].trim() : '',
      skills,
      body: proseM ? proseM[1].trim() : '',
    });
  }
  return agents;
}

/* ---------------- local storyboard generator (no LLM) ---------------- */
function escapeXml(s) { return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c])); }
function shotCardSVG({ index, total, label, sub }) {
  const palettes = [['#ff4d4d', '#7a1f1f'], ['#2f6df6', '#0b2a66'], ['#3ecf8e', '#0f5132'], ['#f5b942', '#7a5410'], ['#a855f7', '#3b0f5e']];
  const [c1, c2] = palettes[(index - 1) % palettes.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
    <rect width="1280" height="720" fill="url(#g)"/>
    <rect x="48" y="48" width="84" height="84" rx="16" fill="rgba(255,255,255,0.16)"/>
    <text x="90" y="108" font-family="Inter, sans-serif" font-size="52" font-weight="700" fill="#fff" text-anchor="middle">${index}</text>
    <text x="64" y="300" font-family="Inter, sans-serif" font-size="64" font-weight="700" fill="#fff">${escapeXml(label)}</text>
    <text x="64" y="370" font-family="Inter, sans-serif" font-size="30" fill="rgba(255,255,255,0.85)">${escapeXml(sub)}</text>
    <text x="64" y="660" font-family="Inter, sans-serif" font-size="24" fill="rgba(255,255,255,0.6)">Shot ${index} / ${total}</text>
  </svg>`;
}
async function renderShotPNG(spec) {
  const svg = shotCardSVG(spec);
  return sharp(Buffer.from(svg)).png().toBuffer();
}
function buildPlan(idea) {
  const clean = (idea || '').trim() || 'an unexpected idea';
  const words = clean.split(/\s+/).filter(Boolean).slice(0, 6);
  const subject = words.slice(0, 3).join(' ') || clean;
  const hook = `The truth about ${subject} nobody talks about.`;
  const shots = [
    { label: 'The Hook', sub: `Open on: ${subject}.`, voice: hook },
    { label: 'The Setup', sub: 'Show the everyday assumption.', voice: `Everyone assumes ${subject} works one way — but here is what is really going on.` },
    { label: 'The Twist', sub: 'Reveal the unexpected turn.', voice: `Then it flips: the detail everyone misses changes everything.` },
    { label: 'The Payoff', sub: 'Land the takeaway.', voice: `So the next time you think about ${subject}, you will know exactly what to do.` },
  ];
  const voiceLines = shots.map((s, i) => `(${i + 1}) ${s.voice}`).join('\n');
  return { idea: clean, hook, shots, voiceLines };
}
async function createProject(idea) {
  const plan = buildPlan(idea);
  const id = base64url(crypto.randomBytes(9));
  const dir = path.join(PROJECTS_DIR, id);
  await fsp.mkdir(dir, { recursive: true });
  const cards = [];
  for (let i = 0; i < plan.shots.length; i++) {
    const buf = await renderShotPNG({ index: i + 1, total: plan.shots.length, label: plan.shots[i].label, sub: plan.shots[i].sub });
    const file = `shot-${i + 1}.png`;
    await fsp.writeFile(path.join(dir, file), buf);
    cards.push(buf);
  }
  // contact sheet (2-col grid)
  const thumbs = await Promise.all(cards.map((b) => sharp(b).resize(640, 360).png().toBuffer()));
  const rows = Math.ceil(thumbs.length / 2);
  const composite = thumbs.map((buf, i) => ({ input: buf, left: (i % 2) * 640, top: Math.floor(i / 2) * 360 }));
  const sheet = await sharp({ create: { width: 1280, height: 360 * rows, channels: 4, background: { r: 16, g: 17, b: 20, alpha: 1 } } })
    .composite(composite).png().toBuffer();
  await fsp.writeFile(path.join(dir, 'sheet.png'), sheet);
  const storyboard = [
    `# Storyboard — ${plan.idea}`,
    ``,
    `HOOK: ${plan.hook}`,
    ``,
    ...plan.shots.map((s, i) => `Shot ${i + 1} — ${s.label}\n  Visual: ${s.sub}\n  Voice: ${s.voice}`),
    ``,
    `VOICE LINES`,
    plan.voiceLines,
    ``,
    `Rendered: ${cards.length} shot cards + sheet.png (add ffmpeg + a key to render an MP4).`,
  ].join('\n');
  await fsp.writeFile(path.join(dir, 'storyboard.txt'), storyboard);
  const meta = { id, idea: plan.idea, hook: plan.hook, shots: plan.shots.length, createdAt: Date.now(), files: ['storyboard.txt', 'sheet.png', ...plan.shots.map((_, i) => `shot-${i + 1}.png`)] };
  await writeJsonFile(path.join(dir, 'index.json'), meta);
  return meta;
}

/* ---------------- static ---------------- */
async function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403).end('Forbidden'); return; }
  try { const data = await fsp.readFile(filePath); res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' }); res.end(data); }
  catch { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); }
}

/* ---------------- server ---------------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = u.pathname;
  try {
    // project files
    if (p.startsWith('/files/')) {
      const parts = p.slice('/files/'.length).split('/');
      const [id, name] = parts;
      const safe = /^[a-zA-Z0-9._-]+$/.test(name || '');
      if (!safe) { res.writeHead(400).end('Bad name'); return; }
      const fp = path.join(PROJECTS_DIR, id, name);
      if (!fp.startsWith(PROJECTS_DIR)) { res.writeHead(403).end('Forbidden'); return; }
      try { const data = await fsp.readFile(fp); res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' }); res.end(data); }
      catch { res.writeHead(404).end('Missing'); }
      return;
    }

    if (p === '/api/account' && req.method === 'GET') return json(res, 200, await connectionStatus());
    if (p === '/api/account' && req.method === 'PUT') {
      const body = JSON.parse(await readBody(req) || '{}');
      const config = await ensureConfig();
      const yt = config.youtube || {};
      if (body.client_id !== undefined) yt.client_id = String(body.client_id).trim();
      if (body.client_secret !== undefined) yt.client_secret = String(body.client_secret).trim();
      if (body.redirect_uri !== undefined) { const uri = String(body.redirect_uri).trim(); yt.redirect_uris = uri ? [uri] : yt.redirect_uris || []; }
      config.youtube = yt;
      const channel = config.channel || {};
      for (const k of ['channelName', 'channelDescription', 'defaultCategory', 'defaultPrivacy', 'websiteUrl', 'businessEmail']) if (body[k] !== undefined) channel[k] = body[k];
      config.channel = channel;
      await writeJsonFile(CREDENTIALS_PATH, config);
      return json(res, 200, await connectionStatus());
    }

    if (p === '/api/connect/start' && req.method === 'POST') {
      const config = await ensureConfig();
      const yt = config.youtube || {};
      if (!yt.client_id || !yt.client_secret) return json(res, 400, { error: 'Add your YouTube client ID and secret first, then connect.' });
      const redirectUri = (Array.isArray(yt.redirect_uris) && yt.redirect_uris[0]) || `http://127.0.0.1:${PORT}/oauth/callback`;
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
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `ytst_sid=${sess.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600` });
      res.end(JSON.stringify({ url: authUrl.toString() }));
      return;
    }

    if (p === '/oauth/callback' && req.method === 'GET') {
      const code = u.searchParams.get('code'); const state = u.searchParams.get('state'); const error = u.searchParams.get('error');
      const sid = parseCookies(req).ytst_sid; const sess = sid ? sessions.get(sid) : null; sessions.delete(sid);
      if (error) return res.end(oauthCallbackHtml({ ok: false, title: 'Connection cancelled', detail: error }));
      if (!code || !sess || sess.state !== state) return res.end(oauthCallbackHtml({ ok: false, title: 'Connection failed', detail: 'State mismatch or session expired. Try again.' }));
      const config = await ensureConfig(); const yt = config.youtube || {};
      const redirectUri = (Array.isArray(yt.redirect_uris) && yt.redirect_uris[0]) || `http://127.0.0.1:${PORT}/oauth/callback`;
      const tok = await httpsJson('POST', GOOGLE_TOKEN_URL, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: yt.client_id, client_secret: yt.client_secret, code, code_verifier: sess.verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' }).toString() });
      if (tok.status !== 200 || !tok.body || !tok.body.access_token) { const d = (tok.body && (tok.body.error_description || tok.body.error)) || 'Token exchange failed.'; return res.end(oauthCallbackHtml({ ok: false, title: 'Connection failed', detail: d })); }
      const t = tok.body; const doc = { access_token: t.access_token, refresh_token: t.refresh_token || null, scope: t.scope, token_type: t.token_type, expiry_date: t.expires_in ? Date.now() + t.expires_in * 1000 : null, channel: null };
      try { const ch = await httpsJson('GET', `${YOUTUBE_API}?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${t.access_token}` } }); if (ch.body && Array.isArray(ch.body.items) && ch.body.items[0]) { const it = ch.body.items[0]; doc.channel = { id: it.id, title: it.snippet.title }; const cfg = await ensureConfig(); if (!cfg.channel || !cfg.channel.channelName) { cfg.channel = cfg.channel || {}; cfg.channel.channelName = it.snippet.title; await writeJsonFile(CREDENTIALS_PATH, cfg); } } } catch {}
      await writeJsonFile(TOKENS_PATH, doc);
      return res.end(oauthCallbackHtml({ ok: true, title: 'YouTube account connected', detail: doc.channel ? `Signed in as ${doc.channel.title}.` : 'Your account is linked.' }));
    }

    if (p === '/api/skills' && req.method === 'GET') return json(res, 200, SKILLS);
    if (p === '/api/agents' && req.method === 'GET') return json(res, 200, await parseAgents());

    if (p === '/api/projects' && req.method === 'GET') {
      const list = [];
      try { for (const id of await fsp.readdir(PROJECTS_DIR)) { const meta = await readJsonFile(path.join(PROJECTS_DIR, id, 'index.json'), null); if (meta) list.push(meta); } } catch {}
      list.sort((a, b) => b.createdAt - a.createdAt);
      return json(res, 200, list);
    }
    if (p === '/api/projects' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const meta = await createProject(body.idea);
      return json(res, 200, meta);
    }

    // calendar (automation) — no two posts share the same hour
    if (p === '/api/calendar' && req.method === 'GET') return json(res, 200, await readJsonFile(path.join(DATA_DIR, 'calendar.json'), []));
    if (p === '/api/calendar' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const cal = await readJsonFile(path.join(DATA_DIR, 'calendar.json'), []);
      const key = `${body.date} ${String(body.hour).padStart(2, '0')}`;
      if (cal.some((x) => `${x.date} ${String(x.hour).padStart(2, '0')}` === key)) return json(res, 409, { error: 'Two posts cannot share the same hour. Pick another time.' });
      const post = { id: base64url(crypto.randomBytes(6)), date: body.date, hour: Number(body.hour), platform: body.platform || 'YouTube', file: body.file || '', caption: body.caption || '', createdAt: Date.now() };
      cal.push(post); cal.sort((a, b) => (a.date + a.hour) < (b.date + b.hour) ? -1 : 1);
      await writeJsonFile(path.join(DATA_DIR, 'calendar.json'), cal);
      return json(res, 200, post);
    }
    if (p.startsWith('/api/calendar/') && req.method === 'DELETE') {
      const id = p.slice('/api/calendar/'.length);
      const cal = await readJsonFile(path.join(DATA_DIR, 'calendar.json'), []);
      const next = cal.filter((x) => x.id !== id);
      await writeJsonFile(path.join(DATA_DIR, 'calendar.json'), next);
      return json(res, 200, { ok: true });
    }

    // keywords / DM inbox — one word always has one link
    if (p === '/api/keywords' && req.method === 'GET') return json(res, 200, await readJsonFile(path.join(DATA_DIR, 'keywords.json'), []));
    if (p === '/api/keywords' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const list = await readJsonFile(path.join(DATA_DIR, 'keywords.json'), []);
      const word = String(body.word || '').trim().toLowerCase();
      if (!word) return json(res, 400, { error: 'Word required.' });
      const entry = { word, link: body.link || '', reply: body.reply || '', used: 0 };
      const i = list.findIndex((x) => x.word === word);
      if (i >= 0) list[i] = { ...list[i], ...entry }; else list.push(entry);
      await writeJsonFile(path.join(DATA_DIR, 'keywords.json'), list);
      return json(res, 200, entry);
    }
    if (p.startsWith('/api/keywords/') && req.method === 'DELETE') {
      const word = decodeURIComponent(p.slice('/api/keywords/'.length));
      const list = await readJsonFile(path.join(DATA_DIR, 'keywords.json'), []);
      await writeJsonFile(path.join(DATA_DIR, 'keywords.json'), list.filter((x) => x.word !== word));
      return json(res, 200, { ok: true });
    }

    // automation settings + log
    if (p === '/api/automation' && req.method === 'GET') return json(res, 200, await readJsonFile(path.join(DATA_DIR, 'automation.json'), { enabled: false, log: [] }));
    if (p === '/api/automation' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const cur = await readJsonFile(path.join(DATA_DIR, 'automation.json'), { enabled: false, log: [] });
      if (typeof body.enabled === 'boolean') cur.enabled = body.enabled;
      if (body.log) cur.log = (cur.log || []).concat(body.log).slice(-50);
      await writeJsonFile(path.join(DATA_DIR, 'automation.json'), cur);
      return json(res, 200, cur);
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    res.writeHead(405, { 'Content-Type': 'text/plain' }).end('Method not allowed');
  } catch (err) {
    json(res, 500, { error: String(err && err.message ? err.message : err) });
  }
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
  console.log(`Studio running at http://${shown}:${PORT}  (no API key, no native deps)`);
});
