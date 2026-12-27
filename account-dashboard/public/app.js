'use strict';

const $ = (id) => document.getElementById(id);
const fields = [
  'client_id', 'client_secret', 'redirect_uri',
  'channelName', 'channelDescription', 'defaultCategory',
  'defaultPrivacy', 'websiteUrl', 'businessEmail',
];

let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast ' + kind; }, 2600);
}

async function load() {
  try {
    const res = await fetch('/api/account');
    const data = await res.json();
    // Populate form values.
    for (const f of fields) {
      if (data.channelProfile && data.channelProfile[f] !== undefined) {
        $(f).value = data.channelProfile[f] ?? '';
      }
    }
    // Note: the server never returns raw client_id / client_secret, so the
    // secret fields stay empty and must be re-entered on each save (by design).
    if (data.redirectUri) $('redirect_uri').value = data.redirectUri;

    renderStatus(data);
  } catch (e) {
    toast('Could not load account data', 'bad');
  }
}

function renderStatus(data) {
  const pill = $('status-pill');
  const dot = document.querySelector('#connect-state .dot');
  const text = $('connect-text');

  if (data.connected) {
    pill.textContent = 'Connected';
    pill.className = 'pill pill-ok';
    dot.className = 'dot ok';
    const name = data.channel && data.channel.title ? data.channel.title : 'your account';
    text.textContent = `Connected as ${name}.`;
    $('connect-btn').textContent = 'Reconnect YouTube account';
    $('connect-hint').textContent = data.clientId ? `Client ID: ${data.clientId}` : '';
  } else if (data.hasClient) {
    pill.textContent = 'Configured';
    pill.className = 'pill pill-warn';
    dot.className = 'dot warn';
    text.textContent = 'Credentials saved. Connect to finish linking.';
    $('connect-hint').textContent = `Client ID: ${data.clientId}`;
  } else {
    pill.textContent = 'Not configured';
    pill.className = 'pill pill-bad';
    dot.className = 'dot bad';
    text.textContent = 'Add your API credentials, then connect.';
    $('connect-hint').textContent = '';
  }
}

async function save() {
  const payload = {};
  for (const f of fields) payload[f] = $(f).value.trim();
  try {
    const res = await fetch('/api/account', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    // Clear secret fields so they are not echoed back.
    $('client_secret').value = '';
    renderStatus(data);
    toast('Saved to config/credentials.json', 'ok');
  } catch (e) {
    toast(e.message || 'Save failed', 'bad');
  }
}

document.querySelectorAll('[data-save]').forEach((b) => b.addEventListener('click', save));

async function connect() {
  try {
    const res = await fetch('/api/connect/start', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not start connection');
    const win = window.open(data.url, 'yt-oauth', 'width=520,height=720');
    if (!win) toast('Allow pop-ups to connect your account', 'bad');
  } catch (e) {
    toast(e.message || 'Connection failed', 'bad');
  }
}
$('connect-btn').addEventListener('click', connect);

// The OAuth popup posts back when done.
window.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'oauth-done') {
    if (e.data.ok) toast('YouTube account connected', 'ok');
    else toast('Connection did not complete', 'bad');
    load();
  }
});

load();
