'use strict';

/* ---------- Helpers ---------- */
const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- Models (Google AI Studio) ---------- */
const DEFAULT_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash-preview-09-2025',
  'gemini-2.5-flash-lite-preview-09-2025',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
  'gemini-pro-latest',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-2.0-flash',
  'gemini-2.0-flash-001',
  'gemini-2.0-flash-lite',
  'gemini-2.0-flash-lite-001',
  'gemini-2.0-pro-exp',
  'gemini-exp-1206',
  'gemini-1.5-pro',
  'gemini-1.5-flash',
  'gemini-1.5-flash-8b',
  'gemma-3-27b-it',
  'gemma-3-12b-it',
  'gemma-3-4b-it'
];

let settings = store.get('aab_settings', { gh: '', key: '', vis: 'public' });
let models = store.get('aab_models', DEFAULT_MODELS);
let model = store.get('aab_model', models[0]);
let history = [];                       // {role:'user'|'model', text}
let project = newProject();
let busy = false;

function newProject() { return { name: '', files: {}, repo: null, pushed: {}, pagesTried: false }; }

/* ---------- System prompt ---------- */
const SYSTEM_PROMPT = `You are an expert software engineer that builds complete, working apps from a user's description (the user writes in Bengali or English).

Return ONLY one JSON object, no markdown fences, no extra text:
{"reply": string, "repoName": string, "files": [{"path": string, "content": string}]}

Rules:
- "reply": a short, friendly explanation in Bengali (what you built, how to run it, what to do next). No code in it.
- "repoName": lowercase ascii kebab-case, 3-40 chars, describes the app.
- "files": the COMPLETE contents of every file you create or change. Never use placeholders like "..." or "rest of code". Paths are relative, with forward slashes, no leading slash.
- For web apps prefer plain HTML/CSS/JS with index.html in the root so it works on GitHub Pages. Make the UI clean, responsive and modern.
- For Android apps return a full Gradle project and a workflow at .github/workflows/build.yml that builds the APK with GitHub Actions and uploads it as an artifact.
- Always include a README.md written in Bengali with simple run/build steps.
- When the user asks for changes to an existing project, return only the new or changed files, each with its full content.`;

/* ---------- Render ---------- */
function renderModels() {
  const sel = $('#modelSelect');
  sel.textContent = '';
  if (!models.includes(model)) models = [model, ...models];
  models.forEach((m) => {
    const o = h('option', '', m);
    o.value = m;
    if (m === model) o.selected = true;
    sel.append(o);
  });
}
function updateHint() {
  $('#hint').hidden = !!(settings.key && settings.gh);
}
function scrollDown() { const c = $('#chat'); c.scrollTop = c.scrollHeight; }
function hideEmpty() { const e = $('#empty'); if (e) e.hidden = true; }

function addUser(text) {
  hideEmpty();
  const m = h('div', 'msg user');
  m.append(h('div', 'bubble', text));
  $('#chat').append(m);
  scrollDown();
}
function addLoader() {
  const m = h('div', 'msg ai');
  m.append(h('div', 'avatar', 'গ'));
  const body = h('div', 'body');
  const l = h('div', 'loader');
  const d = h('span', 'dots');
  d.append(h('i'), h('i'), h('i'));
  l.append(d, h('span', '', 'তৈরি হচ্ছে… বড় অ্যাপে কয়েক মিনিট লাগতে পারে'));
  body.append(l);
  m.append(body);
  $('#chat').append(m);
  scrollDown();
  return m;
}
function addError(msg) {
  const m = h('div', 'msg ai');
  m.append(h('div', 'avatar', 'গ'));
  const body = h('div', 'body');
  body.append(h('div', 'error', msg));
  m.append(body);
  $('#chat').append(m);
  scrollDown();
}

function addAnswer(reply, changed) {
  const m = h('div', 'msg ai');
  m.append(h('div', 'avatar', 'গ'));
  const body = h('div', 'body');
  body.append(h('div', 'reply', reply));

  const card = h('div', 'card');
  const head = h('div', 'card-head');
  head.append(h('strong', '', project.name), h('span', '', changed.length + ' টি ফাইল তৈরি/আপডেট'));
  const files = h('div', 'files');
  changed.forEach((p) => {
    const d = document.createElement('details');
    d.append(h('summary', '', p));
    d.append(h('pre', '', project.files[p]));
    files.append(d);
  });
  const actions = h('div', 'actions');
  const zipBtn = h('button', 'primary', 'ZIP ডাউনলোড');
  zipBtn.type = 'button';
  const ghBtn = h('button', 'ghost', 'GitHub-এ আপলোড');
  ghBtn.type = 'button';
  actions.append(zipBtn, ghBtn);
  const status = h('div', 'status');
  status.hidden = true;

  zipBtn.onclick = downloadZip;
  ghBtn.onclick = () => pushToGithub(ghBtn, status);

  card.append(head, files, actions, status);
  body.append(card);
  m.append(body);
  $('#chat').append(m);
  scrollDown();
}

/* ---------- Gemini ---------- */
function projectContext() {
  const paths = Object.keys(project.files);
  if (!paths.length) return '';
  let out = '\n\n[বর্তমান প্রজেক্ট ফাইল]\n';
  let size = 0;
  for (const p of paths) {
    const chunk = '=== ' + p + ' ===\n' + project.files[p] + '\n';
    if (size + chunk.length > 90000) { out += '=== ' + p + ' === (বড়, বাদ দেওয়া হয়েছে)\n'; continue; }
    out += chunk; size += chunk.length;
  }
  return out;
}

async function callGemini(userText) {
  const isGemma = model.startsWith('gemma');
  const contents = history.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));
  let finalText = userText + projectContext();
  if (isGemma) finalText = SYSTEM_PROMPT + '\n\n---\nব্যবহারকারীর অনুরোধ:\n' + finalText;
  contents.push({ role: 'user', parts: [{ text: finalText }] });

  const big = /gemini-(2\.5|3|pro-latest|flash-latest|flash-lite-latest)|^gemini-(pro|flash)-latest/.test(model);
  const body = { contents, generationConfig: { maxOutputTokens: big ? 65536 : 8192 } };
  if (!isGemma) {
    body.systemInstruction = { parts: [{ text: SYSTEM_PROMPT }] };
    body.generationConfig.responseMimeType = 'application/json';
  }

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.key },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = (data.error && data.error.message) || ('HTTP ' + res.status);
    if (res.status === 400 && /API key/i.test(m)) throw new Error('API key সঠিক নয়। সেটিং থেকে আবার দিন।\n' + m);
    if (res.status === 429) throw new Error('এই মডেলের কোটা শেষ বা খুব বেশি অনুরোধ হয়েছে। অন্য মডেল বেছে নিন বা একটু পরে চেষ্টা করুন।\n' + m);
    if (res.status === 404) throw new Error('এই মডেলটি আপনার key-তে পাওয়া যায়নি। অন্য মডেল বেছে নিন, বা সেটিং থেকে মডেল তালিকা আপডেট করুন।\n' + m);
    throw new Error(m);
  }
  const cand = data.candidates && data.candidates[0];
  const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (!text) throw new Error('AI কোনো উত্তর দেয়নি' + (data.promptFeedback ? ' (অনুরোধ ব্লক হয়েছে)' : '') + '। আবার চেষ্টা করুন।');
  if (cand.finishReason === 'MAX_TOKENS') throw new Error('উত্তর মাঝপথে কেটে গেছে। অ্যাপ ছোট করে বলুন, বা বড় আউটপুটের মডেল (যেমন gemini-2.5-pro) নিন।');
  return text;
}

function parseJSON(t) {
  t = t.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  throw new Error('AI-এর উত্তর পড়া যায়নি। আবার পাঠিয়ে দেখুন, বা অন্য মডেল ব্যবহার করুন।');
}

function cleanPath(p) {
  p = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!p || p.split('/').includes('..')) return null;
  return p;
}
function cleanRepo(n) {
  n = String(n || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return n || 'my-app';
}

/* ---------- Send ---------- */
async function send() {
  const input = $('#input');
  const text = input.value.trim();
  if (!text || busy) return;
  if (!settings.key) { toast('আগে সেটিং থেকে API key সেভ করুন'); openSettings(); return; }

  addUser(text);
  input.value = ''; autosize();
  setBusy(true);
  const loader = addLoader();
  try {
    const raw = await callGemini(text);
    const out = parseJSON(raw);
    const list = Array.isArray(out.files) ? out.files : [];
    const changed = [];
    list.forEach((f) => {
      const p = cleanPath(f && f.path);
      if (p && typeof f.content === 'string') { project.files[p] = f.content; changed.push(p); }
    });
    if (!project.name) project.name = cleanRepo(out.repoName);
    const reply = typeof out.reply === 'string' && out.reply ? out.reply : 'প্রজেক্ট তৈরি হয়েছে।';
    history.push({ role: 'user', text });
    history.push({ role: 'model', text: reply });
    loader.remove();
    if (changed.length) addAnswer(reply, changed);
    else { const m = h('div', 'msg ai'); m.append(h('div', 'avatar', 'গ')); const b = h('div', 'body'); b.append(h('div', 'reply', reply)); m.append(b); $('#chat').append(m); scrollDown(); }
  } catch (e) {
    loader.remove();
    addError(e.message || String(e));
  } finally {
    setBusy(false);
  }
}
function setBusy(v) {
  busy = v;
  $('#sendBtn').disabled = v;
}

/* ---------- ZIP (no library) ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const chunks = [], central = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = enc.encode(path), data = enc.encode(content), crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    chunks.push(new Uint8Array(lh.buffer), name, data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  const count = Object.keys(files).length;
  end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
  end.setUint16(8, count, true); end.setUint16(10, count, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

function downloadZip() {
  if (!Object.keys(project.files).length) return;
  const prefix = project.name + '/';
  const prefixed = {};
  for (const [p, c] of Object.entries(project.files)) prefixed[prefix + p] = c;
  const url = URL.createObjectURL(makeZip(prefixed));
  const a = document.createElement('a');
  a.href = url; a.download = project.name + '.zip';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('ZIP ডাউনলোড শুরু হয়েছে');
}

/* ---------- GitHub ---------- */
function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function gh(path, opt = {}) {
  return fetch('https://api.github.com' + path, {
    ...opt,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + settings.gh,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opt.body ? { 'Content-Type': 'application/json' } : {})
    }
  });
}
async function ghError(res) {
  const d = await res.json().catch(() => ({}));
  let m = d.message || ('HTTP ' + res.status);
  if (res.status === 401) m = 'GitHub token সঠিক নয় বা মেয়াদ শেষ।';
  if (res.status === 403 || res.status === 404) m += ' (token-এ repo ও workflow অনুমতি আছে কিনা দেখুন)';
  return m;
}
function setStatus(el, cls, text, links) {
  el.hidden = false;
  el.className = 'status ' + (cls || '');
  el.textContent = text;
  (links || []).forEach(([label, href]) => {
    const a = h('a', '', label);
    a.href = href; a.target = '_blank'; a.rel = 'noopener';
    el.append(a);
  });
}

async function pushToGithub(btn, status) {
  if (!settings.gh) { toast('আগে সেটিং থেকে GitHub token সেভ করুন'); openSettings(); return; }
  btn.disabled = true;
  try {
    if (!project.repo) {
      setStatus(status, '', 'GitHub অ্যাকাউন্ট যাচাই হচ্ছে…');
      const ur = await gh('/user');
      if (!ur.ok) throw new Error(await ghError(ur));
      const user = await ur.json();
      let name = project.name, created = null;
      for (let i = 0; i < 4 && !created; i++) {
        setStatus(status, '', 'রিপোজিটরি তৈরি হচ্ছে: ' + name);
        const cr = await gh('/user/repos', {
          method: 'POST',
          body: JSON.stringify({ name, private: settings.vis === 'private', description: 'অ্যাপ গড়ি দিয়ে তৈরি' })
        });
        if (cr.ok) created = await cr.json();
        else if (cr.status === 422) name = project.name + '-' + Math.random().toString(36).slice(2, 6);
        else throw new Error(await ghError(cr));
      }
      if (!created) throw new Error('রিপোজিটরি তৈরি করা যায়নি।');
      project.repo = { owner: user.login, name: created.name, branch: created.default_branch || 'main' };
    }

    const { owner, name, branch } = project.repo;
    const paths = Object.keys(project.files).filter((p) => project.pushed[p] !== project.files[p]);
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      setStatus(status, '', 'আপলোড হচ্ছে ' + (i + 1) + '/' + paths.length + ': ' + p);
      const url = '/repos/' + owner + '/' + name + '/contents/' + p.split('/').map(encodeURIComponent).join('/');
      let sha;
      const gr = await gh(url + '?ref=' + encodeURIComponent(branch));
      if (gr.ok) { const j = await gr.json(); sha = j.sha; }
      let pr = await gh(url, { method: 'PUT', body: JSON.stringify({ message: (sha ? 'Update ' : 'Add ') + p, content: b64(project.files[p]), sha, branch }) });
      if (pr.status === 409) {
        const g2 = await gh(url + '?ref=' + encodeURIComponent(branch));
        if (g2.ok) sha = (await g2.json()).sha;
        pr = await gh(url, { method: 'PUT', body: JSON.stringify({ message: 'Update ' + p, content: b64(project.files[p]), sha, branch }) });
      }
      if (!pr.ok) throw new Error(p + ' আপলোড হয়নি: ' + (await ghError(pr)));
      project.pushed[p] = project.files[p];
    }

    const links = [
      ['রিপোজিটরি খুলুন', 'https://github.com/' + owner + '/' + name],
      ['ZIP ডাউনলোড লিংক (GitHub)', 'https://github.com/' + owner + '/' + name + '/archive/refs/heads/' + branch + '.zip']
    ];
    if (project.files['index.html'] && !project.pagesTried) {
      project.pagesTried = true;
      setStatus(status, '', 'ওয়েবসাইট চালু করা হচ্ছে (GitHub Pages)…');
      try { await gh('/repos/' + owner + '/' + name + '/pages', { method: 'POST', body: JSON.stringify({ source: { branch, path: '/' } }) }); } catch {}
    }
    if (project.files['index.html']) links.push(['লাইভ ওয়েবসাইট (১-২ মিনিট পরে চালু হবে)', 'https://' + owner + '.github.io/' + name + '/']);
    setStatus(status, 'ok', '✓ GitHub-এ আপলোড সম্পন্ন', links);
  } catch (e) {
    setStatus(status, 'err', e.message || String(e));
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Settings ---------- */
function openSettings() {
  $('#keyInput').value = settings.key || '';
  $('#ghInput').value = settings.gh || '';
  $('#visInput').value = settings.vis || 'public';
  $('#modelsInfo').textContent = 'বর্তমানে ' + models.length + ' টি মডেল';
  $('#settings').showModal();
}
async function refreshModels() {
  const key = $('#keyInput').value.trim() || settings.key;
  const info = $('#modelsInfo');
  if (!key) { info.textContent = 'আগে API key লিখুন।'; return; }
  info.textContent = 'আনা হচ্ছে…';
  try {
    const list = [];
    let token = '';
    do {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { headers: { 'x-goog-api-key': key } });
      const d = await r.json();
      if (!r.ok) throw new Error((d.error && d.error.message) || ('HTTP ' + r.status));
      (d.models || []).forEach((m) => {
        if ((m.supportedGenerationMethods || []).includes('generateContent')) list.push(m.name.replace(/^models\//, ''));
      });
      token = d.nextPageToken || '';
    } while (token);
    if (!list.length) throw new Error('কোনো মডেল পাওয়া যায়নি');
    models = list;
    store.set('aab_models', models);
    if (!models.includes(model)) { model = models[0]; store.set('aab_model', model); }
    renderModels();
    info.textContent = '✓ ' + models.length + ' টি মডেল পাওয়া গেছে';
  } catch (e) {
    info.textContent = 'ব্যর্থ: ' + e.message;
  }
}

/* ---------- Wire up ---------- */
function autosize() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 180) + 'px';
}

$('#composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
$('#input').addEventListener('input', autosize);
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
$('#modelSelect').addEventListener('change', (e) => { model = e.target.value; store.set('aab_model', model); });
$('#openSettings').addEventListener('click', openSettings);
$('#closeSettings').addEventListener('click', () => $('#settings').close());
$('#refreshModels').addEventListener('click', refreshModels);
document.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
  const i = document.getElementById(b.dataset.toggle);
  const show = i.type === 'password';
  i.type = show ? 'text' : 'password';
  b.textContent = show ? 'লুকান' : 'দেখুন';
}));
$('#settingsForm').addEventListener('submit', (e) => {
  e.preventDefault();
  settings = { key: $('#keyInput').value.trim(), gh: $('#ghInput').value.trim(), vis: $('#visInput').value };
  store.set('aab_settings', settings);
  updateHint();
  $('#settings').close();
  toast('সেভ হয়েছে ✓');
});
document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { $('#input').value = c.dataset.p; autosize(); $('#input').focus(); }));
$('#newChat').addEventListener('click', () => {
  if (busy) return;
  history = []; project = newProject();
  document.querySelectorAll('#chat .msg').forEach((m) => m.remove());
  $('#empty').hidden = false;
  toast('নতুন চ্যাট শুরু');
});

renderModels();
updateHint();
