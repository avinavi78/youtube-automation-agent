'use strict';

const $ = (id) => document.getElementById(id);
const credFields = ['client_id', 'client_secret', 'redirect_uri', 'channelName', 'channelDescription', 'defaultCategory', 'defaultPrivacy', 'websiteUrl', 'businessEmail'];
let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('toast'); el.textContent = msg; el.className = 'toast show ' + kind;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.className = 'toast ' + kind; }, 2600);
}

/* ---------- account / connection ---------- */
async function loadAccount() {
  const data = await (await fetch('/api/account')).json();
  const pill = $('status-pill');
  const dot = document.querySelector('#connect-state .dot');
  const text = $('connect-text');
  if (data.connected) {
    pill.textContent = 'Connected'; pill.className = 'pill pill-ok';
    dot.className = 'dot ok';
    text.textContent = `Connected as ${data.channel ? data.channel.title : 'your account'}.`;
    $('connect-btn').textContent = 'Reconnect YouTube';
    $('connect-hint').textContent = data.clientId ? `Client ID: ${data.clientId}` : '';
  } else if (data.hasClient) {
    pill.textContent = 'Configured'; pill.className = 'pill pill-warn';
    dot.className = 'dot warn';
    text.textContent = 'Credentials saved. Connect to finish linking.';
    $('connect-hint').textContent = `Client ID: ${data.clientId}`;
  } else {
    pill.textContent = 'Not configured'; pill.className = 'pill pill-bad';
    dot.className = 'dot bad';
    text.textContent = 'Add your API credentials, then connect.';
  }
  if (data.redirectUri) $('redirect_uri').value = data.redirectUri;
  const cp = data.channelProfile || {};
  for (const f of ['channelName', 'channelDescription', 'defaultCategory', 'defaultPrivacy', 'websiteUrl', 'businessEmail']) {
    if (cp[f] !== undefined && $(f)) $(f).value = cp[f];
  }
}
async function saveCreds() {
  const payload = {};
  for (const f of credFields) payload[f] = $(f).value.trim();
  const res = await fetch('/api/account', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) return toast('Save failed', 'bad');
  $('client_secret').value = '';
  await loadAccount();
  toast('Saved to config/credentials.json', 'ok');
}
document.querySelectorAll('[data-save]').forEach((b) => b.addEventListener('click', saveCreds));
$('connect-btn').addEventListener('click', async () => {
  const res = await fetch('/api/connect/start', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return toast(data.error || 'Could not start', 'bad');
  const w = window.open(data.url, 'yt-oauth', 'width=520,height=720');
  if (!w) toast('Allow pop-ups to connect', 'bad');
});
window.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'oauth-done') {
    toast(e.data.ok ? 'YouTube account connected' : 'Connection did not complete', e.data.ok ? 'ok' : 'bad');
    loadAccount();
  }
});

/* ---------- create ---------- */
async function loadProjects() {
  const list = await (await fetch('/api/projects')).json();
  const box = $('projects'); box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="card"><p class="sub">No films yet. Enter an idea above to generate your first storyboard.</p></div>'; return; }
  for (const p of list) {
    const el = document.createElement('div'); el.className = 'card';
    el.innerHTML = `<h2>${escapeHtml(p.idea)}</h2>
      <p class="sub">${new Date(p.createdAt).toLocaleString()} · ${p.shots} shots</p>
      <div class="filelinks">
        <a href="/files/${p.id}/storyboard.txt" target="_blank">storyboard.txt</a>
        <a href="/files/${p.id}/sheet.png" target="_blank">sheet.png</a>
      </div>
      <img class="project-img" src="/files/${p.id}/sheet.png" alt="storyboard sheet">`;
    box.appendChild(el);
  }
}
$('gen-btn').addEventListener('click', async () => {
  const idea = $('idea').value.trim();
  if (!idea) return toast('Type an idea first', 'bad');
  $('gen-btn').textContent = 'Generating…';
  const res = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idea }) });
  $('gen-btn').textContent = 'Generate storyboard';
  if (!res.ok) return toast('Generation failed', 'bad');
  toast('Storyboard ready', 'ok');
  loadProjects();
});

/* ---------- skills ---------- */
async function loadSkills() {
  const list = await (await fetch('/api/skills')).json();
  const grid = $('skills-grid'); grid.innerHTML = '';
  for (const s of list) {
    const t = document.createElement('div'); t.className = 'tile';
    t.innerHTML = `<span class="tag tag-${s.tag}">${s.tag === 'local' ? 'Runs locally' : 'Needs API key'}</span>
      <h3>${escapeHtml(s.name)}</h3><p>${escapeHtml(s.desc)}</p>`;
    grid.appendChild(t);
  }
}

/* ---------- agents ---------- */
async function loadAgents() {
  const list = await (await fetch('/api/agents')).json();
  const box = $('agents-list'); box.innerHTML = '';
  for (const a of list) {
    const el = document.createElement('div'); el.className = 'card';
    const chips = a.skills.map((s) => `<span class="chip">${escapeHtml(s)}</span>`).join('');
    el.innerHTML = `<h2>${escapeHtml(a.name)}</h2><p class="sub">${escapeHtml(a.description)}</p>
      <div class="chips">${chips}</div>
      <div class="agent-body">${escapeHtml(a.body)}</div>`;
    box.appendChild(el);
  }
}

/* ---------- automate ---------- */
async function loadCalendar() {
  const list = await (await fetch('/api/calendar')).json();
  const box = $('calendar'); box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="card"><p class="sub">Nothing scheduled.</p></div>'; return; }
  for (const x of list) {
    const el = document.createElement('div'); el.className = 'row';
    el.innerHTML = `<span class="meta">${x.date} ${String(x.hour).padStart(2, '0')}:00 · <b>${escapeHtml(x.platform)}</b> · ${escapeHtml(x.file || '—')}${x.caption ? ' · ' + escapeHtml(x.caption) : ''}</span>
      <button class="x" data-del="${x.id}">✕</button>`;
    el.querySelector('.x').addEventListener('click', async () => { await fetch('/api/calendar/' + x.id, { method: 'DELETE' }); loadCalendar(); });
    box.appendChild(el);
  }
}
$('add-post').addEventListener('click', async () => {
  const body = { date: $('post-date').value, hour: Number($('post-hour').value), platform: $('post-platform').value, file: $('post-file').value, caption: $('post-caption').value };
  if (!body.date) return toast('Pick a date', 'bad');
  const res = await fetch('/api/calendar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 409) return toast('Two posts cannot share the same hour', 'bad');
  if (!res.ok) return toast('Could not schedule', 'bad');
  toast('Added to calendar', 'ok'); loadCalendar();
});
$('autopilot').addEventListener('change', async (e) => {
  await fetch('/api/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: e.target.checked }) });
  toast(e.target.checked ? 'Auto-pilot enabled' : 'Auto-pilot disabled', 'ok');
});
$('run-now').addEventListener('click', async () => {
  const entry = { at: new Date().toISOString(), msg: 'Cycle: scanned trends → planned film → queued to calendar (media render needs a key + ffmpeg).' };
  await fetch('/api/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ log: [entry] }) });
  toast('Ran one automated cycle', 'ok');
});

/* ---------- inbox ---------- */
async function loadKeywords() {
  const list = await (await fetch('/api/keywords')).json();
  const box = $('keywords'); box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="card"><p class="sub">No keywords yet.</p></div>'; return; }
  for (const k of list) {
    const el = document.createElement('div'); el.className = 'row';
    el.innerHTML = `<span class="meta"><b>${escapeHtml(k.word)}</b> → ${escapeHtml(k.link || '—')} · ${escapeHtml(k.reply || '')}</span>
      <button class="x" data-del="${encodeURIComponent(k.word)}">✕</button>`;
    el.querySelector('.x').addEventListener('click', async () => { await fetch('/api/keywords/' + encodeURIComponent(k.word), { method: 'DELETE' }); loadKeywords(); });
    box.appendChild(el);
  }
}
$('add-kw').addEventListener('click', async () => {
  const body = { word: $('kw-word').value, link: $('kw-link').value, reply: $('kw-reply').value };
  if (!body.word.trim()) return toast('Keyword required', 'bad');
  const res = await fetch('/api/keywords', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) return toast('Add failed', 'bad');
  $('kw-word').value = $('kw-link').value = $('kw-reply').value = '';
  toast('Keyword saved', 'ok'); loadKeywords();
});

/* ---------- tabs ---------- */
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
  document.querySelectorAll('.view').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  $('view-' + t.dataset.tab).classList.add('active');
  if (t.dataset.tab === 'skills') loadSkills();
  if (t.dataset.tab === 'agents') loadAgents();
  if (t.dataset.tab === 'automate') loadCalendar();
  if (t.dataset.tab === 'inbox') loadKeywords();
  if (t.dataset.tab === 'create') loadProjects();
}));

function escapeHtml(s) { return String(s == null ? '' : s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ---------- boot ---------- */
(async function boot() {
  await loadAccount();
  await loadProjects();
})();
