import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { NativeVideo, NativePlayer } from './nativeVideo.js';
import { App } from '@capacitor/app';
import { StatusBar } from '@capacitor/status-bar';
import { ScreenOrientation } from '@capacitor/screen-orientation';
import { PLAYLISTS } from './playlists.js';
import { parsePlaylist } from './m3u.js';
import { Player } from './player.js';

const $ = (id) => document.getElementById(id);
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  play: svg('<path fill="currentColor" stroke="none" d="M7 4.5v15l13-7.5z"/>'),
  pause: svg('<path fill="currentColor" stroke="none" d="M6 4h4v16H6zM14 4h4v16h-4z"/>'),
  vol: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>'),
  mute: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  pip: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor"/>'),
  list: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  exitFull: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
  hide: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M14 9l3 3-3 3"/>')
};

const webVideo = $('video');
const stage = $('stage');
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage pieno */ } }
};

// Su Android i canali si riproducono con ExoPlayer nativo (niente CORS, ClearKey e header gestiti dal sistema).
// Nel browser (sviluppo) resta il player web con hls.js / dash.js.
const BUILD = 'build-v6';
const nativeOK = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativePlayer');
// In modalità nativa "video" è un oggetto che comanda ExoPlayer (che disegna dietro la pagina), altrimenti il <video> web.
const video = nativeOK ? new NativeVideo() : webVideo;
if (nativeOK) {
  document.documentElement.classList.add('native');
  document.body.classList.add('native');
}

let loadedAt = 0;
const fmtTime = (s) => {
  const d = new Date(s);
  return isNaN(d) ? '' : d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
};

let channels = [];
let currentGroup = store.get('group', 'all');
let currentId = store.get('lastChannel', null);
let query = '';

/* ---------------- icone ---------------- */
$('btnSettings').innerHTML = ICON.gear;
$('btnList').innerHTML = ICON.list;
$('btnRefresh').innerHTML = ICON.refresh;
$('btnHide').innerHTML = ICON.hide;
$('btnFull').innerHTML = ICON.full;
$('btnPip').innerHTML = ICON.pip;
$('btnPlay').innerHTML = ICON.play;
$('btnMute').innerHTML = ICON.vol;
if (!nativeOK && document.pictureInPictureEnabled) $('btnPip').hidden = false;

/* ---------------- liste ---------------- */
async function fetchPlaylist(pl, force) {
  const key = 'pl:' + pl.id;
  try {
    let text;
    if (Capacitor.isNativePlatform()) {
      // richiesta nativa: nessun blocco CORS per le liste
      const res = await CapacitorHttp.get({ url: pl.url, responseType: 'text', headers: { 'Cache-Control': 'no-cache' } });
      if (res.status >= 400) throw new Error('HTTP ' + res.status);
      text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    } else {
      const res = await fetch(pl.url, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      text = await res.text();
    }
    if (!/^[[{]/.test(text.replace(/^﻿/, '').trim()) && !text.includes('#EXTM3U') && !text.includes('#EXTINF')) throw new Error('Formato non valido');
    store.set(key, text);
    return { text, cached: false };
  } catch (err) {
    const cached = store.get(key, null);
    if (cached) return { text: cached, cached: true };
    throw err;
  }
}

async function loadAll(force) {
  $('btnRefresh').firstElementChild.style.animation = 'sp .8s linear infinite';
  $('status').textContent = 'Caricamento liste…';
  const results = await Promise.allSettled(PLAYLISTS.map((p) => fetchPlaylist(p, force)));
  const all = [];
  const notes = [];
  results.forEach((r, i) => {
    const pl = PLAYLISTS[i];
    if (r.status === 'fulfilled') {
      const items = parsePlaylist(r.value.text, pl);
      all.push(...items);
      notes.push(`${pl.name}: ${items.length}${r.value.cached ? ' (offline)' : ''}`);
    } else {
      notes.push(`${pl.name}: errore`);
    }
  });
  channels = all;
  loadedAt = Date.now();
  const warn = Capacitor.isNativePlatform() && !nativeOK ? '⚠ PLAYER NATIVO NON ATTIVO (APK vecchio o build senza ExoPlayer) · ' : '';
  $('status').textContent = warn + notes.join(' · ') + ' · ' + BUILD + ' · Player: ' + (nativeOK ? 'ExoPlayer' : 'web');
  if (warn) $('status').style.color = '#ff8aa5';
  $('btnRefresh').firstElementChild.style.animation = '';
  buildGroups();
  renderList();
}

function buildGroups() {
  const sel = $('groupSelect');
  sel.innerHTML = '';
  const optAll = new Option(`Tutti i canali (${channels.length})`, 'all');
  sel.add(optAll);
  PLAYLISTS.forEach((pl) => {
    const inPl = channels.filter((c) => c.source === pl.id);
    if (!inPl.length) return;
    const og = document.createElement('optgroup');
    og.label = pl.name;
    og.appendChild(new Option(`Tutta la lista (${inPl.length})`, `${pl.id}||`));
    [...new Set(inPl.map((c) => c.group))].forEach((g) => {
      og.appendChild(new Option(g, `${pl.id}||${g}`));
    });
    sel.appendChild(og);
  });
  if (![...sel.options].some((o) => o.value === currentGroup)) currentGroup = 'all';
  sel.value = currentGroup;
}

function visibleChannels() {
  let list = channels;
  if (currentGroup !== 'all') {
    const [src, grp] = currentGroup.split('||');
    list = list.filter((c) => c.source === src && (!grp || c.group === grp));
  }
  const q = query.trim().toLowerCase();
  if (q) list = list.filter((c) => c.name.toLowerCase().includes(q) || c.group.toLowerCase().includes(q));
  return list;
}

function renderList() {
  const box = $('list');
  const list = visibleChannels();
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="empty">Nessun canale trovato.</div>'; return; }
  const frag = document.createDocumentFragment();
  let lastSec = null;
  list.forEach((c) => {
    const sec = `${c.sourceName} · ${c.group}`;
    if (sec !== lastSec) {
      const h = document.createElement('div');
      h.className = 'sec';
      h.textContent = c.group;
      frag.appendChild(h);
      lastSec = sec;
    }
    const b = document.createElement('button');
    b.className = 'ch' + (c.id === currentId ? ' on' : '');
    b.dataset.id = c.id;
    const lg = document.createElement('span');
    lg.className = 'lg';
    if (c.logo) lg.style.backgroundImage = `url("${c.logo.replace(/"/g, '%22')}")`;
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = c.name;
    b.append(lg, nm);
    const tm = c.start ? fmtTime(c.start) : '';
    if (tm) {
      const t = document.createElement('span');
      t.className = 'tm';
      t.textContent = tm;
      b.appendChild(t);
    }
    frag.appendChild(b);
  });
  box.appendChild(frag);
}

$('list').addEventListener('click', (e) => {
  const b = e.target.closest('.ch');
  if (!b) return;
  const ch = channels.find((c) => c.id === b.dataset.id);
  if (ch) openChannel(ch);
});

// I link degli eventi (token) scadono: se le liste sono vecchie le riscarica prima di aprire il canale.
async function openChannel(ch) {
  if (Date.now() - loadedAt > 4 * 60 * 1000) {
    await loadAll(true);
    ch = channels.find((c) => c.source === ch.source && c.name === ch.name && c.group === ch.group) || ch;
  }
  playChannel(ch);
}
$('groupSelect').addEventListener('change', (e) => { currentGroup = e.target.value; store.set('group', currentGroup); renderList(); });
$('search').addEventListener('input', (e) => { query = e.target.value; renderList(); });
$('btnRefresh').addEventListener('click', () => loadAll(true));

/* ---------------- player ---------------- */
const player = new Player(webVideo, {
  onError: (msg, detail) => { $('spinner').hidden = true; showError(msg, detail); },
  onQualities: (list) => buildQualityMenu(list)
});

/* ---- video nativo: posizione del rettangolo + eventi ---- */
let lastRect = '';
function syncRect(force) {
  if (!nativeOK) return;
  const r = $('videoWrap').getBoundingClientRect();
  const key = [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(',');
  if (!force && key === lastRect) return;
  lastRect = key;
  NativePlayer.setRect({ x: r.left, y: r.top, w: r.width, h: r.height });
}
if (nativeOK) {
  window.addEventListener('resize', () => syncRect(true));
  window.addEventListener('orientationchange', () => setTimeout(() => syncRect(true), 300));
  if (window.ResizeObserver) new ResizeObserver(() => syncRect(true)).observe($('videoWrap'));
  setInterval(() => syncRect(false), 700);
  NativePlayer.addListener('tracks', (e) => buildQualityMenu((e && e.qualities) || []));
  NativePlayer.addListener('error', (e) => { $('spinner').hidden = true; showError((e && e.message) || 'Errore di riproduzione.', e && e.detail); });
}

function showError(msg, detail) {
  const e = $('errorBox');
  e.textContent = '';
  const b = document.createElement('b');
  b.textContent = msg;
  e.appendChild(b);
  if (detail) {
    const p = document.createElement('pre');
    p.textContent = detail;
    e.appendChild(p);
  }
  e.hidden = false;
}

async function playChannel(ch) {
  currentId = ch.id;
  // gli id non sono stabili tra un avvio e l'altro: si ricorda nome + lista
  store.set('lastName', ch.name);
  store.set('lastSource', ch.source);
  $('nowTitle').textContent = ch.name;
  $('errorBox').hidden = true;
  $('spinner').hidden = false;
  document.querySelectorAll('.ch.on').forEach((n) => n.classList.remove('on'));
  const row = document.querySelector(`.ch[data-id="${CSS.escape(ch.id)}"]`);
  if (row) row.classList.add('on');
  buildQualityMenu([]);
  if (nativeOK) {
    try {
      await NativePlayer.loadChannel({
        url: ch.url,
        title: ch.name,
        headers: ch.headers || {},
        drmType: (ch.drm && ch.drm.type) || '',
        drmKey: (ch.drm && ch.drm.key) || ''
      });
      syncRect(true);
    } catch (err) {
      $('spinner').hidden = true;
      showError('Player nativo non disponibile.', String((err && err.message) || err));
    }
  } else {
    player.load(ch);
  }
  if (document.body.classList.contains('full')) document.body.classList.remove('list-open');
  pokeControls();
}

video.addEventListener('waiting', () => { $('spinner').hidden = false; });
video.addEventListener('playing', () => { $('spinner').hidden = true; $('errorBox').hidden = true; });
video.addEventListener('canplay', () => { $('spinner').hidden = true; });
video.addEventListener('play', syncPlayIcon);
video.addEventListener('pause', syncPlayIcon);
video.addEventListener('volumechange', () => { $('btnMute').innerHTML = video.muted || video.volume === 0 ? ICON.mute : ICON.vol; });

function syncPlayIcon() {
  $('btnPlay').innerHTML = video.paused ? ICON.play : ICON.pause;
  requestWake(!video.paused);
  pokeControls();
}

let wakeLock = null;
async function requestWake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* non supportato */ }
}

$('btnPlay').addEventListener('click', () => { video.paused ? video.play().catch(() => {}) : video.pause(); });
$('btnMute').addEventListener('click', () => { video.muted = !video.muted; });

/* ---------------- barra live / seek ---------------- */
function fmt(s) {
  s = Math.max(0, Math.round(s));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
function updateProgress() {
  const s = video.seekable;
  if (!s || !s.length) return;
  const start = s.start(0);
  const end = s.end(s.length - 1);
  const span = end - start;
  const behind = Math.max(0, end - video.currentTime);
  const pct = span > 0 ? ((video.currentTime - start) / span) * 100 : 100;
  $('fill').style.width = `${Math.min(100, Math.max(0, pct))}%`;
  $('knob').style.left = `${Math.min(100, Math.max(0, pct))}%`;
  const live = behind < 6;
  $('btnLive').classList.toggle('behind', !live);
  $('liveText').textContent = live ? 'In Diretta' : 'Torna al live';
  $('offset').textContent = `-${fmt(behind)}`;
}
setInterval(updateProgress, 500);

$('btnLive').addEventListener('click', () => {
  if (nativeOK) { NativePlayer.seekLive(); return; }
  const e = player.liveEdge();
  if (e !== null) video.currentTime = e - 0.5;
  video.play().catch(() => {});
});

function seekFromEvent(ev) {
  const s = video.seekable;
  if (!s || !s.length) return;
  const r = $('progress').getBoundingClientRect();
  const x = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
  const p = Math.min(1, Math.max(0, x / r.width));
  video.currentTime = s.start(0) + p * (s.end(s.length - 1) - s.start(0));
}
let scrubbing = false;
$('progress').addEventListener('pointerdown', (e) => { scrubbing = true; e.target.setPointerCapture && $('progress').setPointerCapture(e.pointerId); seekFromEvent(e); });
$('progress').addEventListener('pointermove', (e) => { if (scrubbing) seekFromEvent(e); });
$('progress').addEventListener('pointerup', () => { scrubbing = false; });
$('progress').addEventListener('pointercancel', () => { scrubbing = false; });

/* ---------------- impostazioni ---------------- */
function buildQualityMenu(list) {
  const box = $('qualityList');
  box.innerHTML = '';
  const mk = (label, idx) => {
    const b = document.createElement('button');
    b.className = 'opt' + (idx === -1 ? ' on' : '');
    b.textContent = label;
    b.addEventListener('click', () => {
      if (nativeOK) NativePlayer.setQuality({ index: idx });
      else player.setQuality(idx);
      box.querySelectorAll('.opt').forEach((n) => n.classList.remove('on'));
      b.classList.add('on');
    });
    box.appendChild(b);
  };
  mk('Auto', -1);
  [...list].reverse().forEach((q) => mk(q.label, q.index));
}
const fitBox = $('fitList');
[['Adatta', false], ['Riempi', true]].forEach(([label, fill], i) => {
  const b = document.createElement('button');
  b.className = 'opt' + (i === 0 ? ' on' : '');
  b.textContent = label;
  b.addEventListener('click', () => {
    video.classList.toggle('fill', fill);
    fitBox.querySelectorAll('.opt').forEach((n) => n.classList.remove('on'));
    b.classList.add('on');
  });
  fitBox.appendChild(b);
});
$('btnSettings').addEventListener('click', (e) => { e.stopPropagation(); $('settingsPanel').hidden = !$('settingsPanel').hidden; pokeControls(); });

$('btnPip').addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch { $('btnPip').hidden = true; }
});

/* ---------------- fullscreen / lista ---------------- */
async function setFull(on) {
  document.body.classList.toggle('full', on);
  document.body.classList.remove('list-open');
  $('btnFull').innerHTML = on ? ICON.exitFull : ICON.full;
  try {
    if (on) { await StatusBar.hide(); await ScreenOrientation.lock({ orientation: 'landscape' }); }
    else { await StatusBar.show(); await ScreenOrientation.unlock(); }
  } catch { /* browser desktop: plugin assenti */ }
  pokeControls();
  syncRect(true);
  setTimeout(() => syncRect(true), 350); // dopo il cambio di orientamento / barre di sistema
}
$('btnFull').addEventListener('click', () => setFull(!document.body.classList.contains('full')));
$('btnList').addEventListener('click', () => {
  if (document.body.classList.contains('full')) document.body.classList.toggle('list-open');
  else document.body.classList.toggle('list-hidden');
});
$('btnHide').addEventListener('click', () => document.body.classList.add('list-hidden'));

App.addListener('backButton', () => {
  if (!$('settingsPanel').hidden) { $('settingsPanel').hidden = true; return; }
  if (document.body.classList.contains('list-open')) { document.body.classList.remove('list-open'); return; }
  if (document.body.classList.contains('full')) { setFull(false); return; }
  App.minimizeApp();
});
App.addListener('appStateChange', ({ isActive }) => { if (!isActive && !document.pictureInPictureElement) { /* l'audio continua in background se la WebView lo consente */ } });

/* ---------------- tap / doppio tap / auto-hide ---------------- */
const controls = $('controls');
let hideTimer = null;
function pokeControls() {
  controls.classList.remove('hide');
  stage.classList.remove('hide-ui');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!video.paused && $('settingsPanel').hidden) { controls.classList.add('hide'); stage.classList.add('hide-ui'); }
  }, 3500);
}

let lastTap = 0;
let tapTimer = null;
$('videoWrap').addEventListener('click', (e) => {
  if (e.target.closest('.controls') || e.target.closest('.panel')) { pokeControls(); return; }
  if (!$('settingsPanel').hidden) { $('settingsPanel').hidden = true; return; }
  const now = Date.now();
  const rect = $('videoWrap').getBoundingClientRect();
  const side = (e.clientX - rect.left) / rect.width;
  if (now - lastTap < 280 && (side < 0.35 || side > 0.65)) {
    clearTimeout(tapTimer);
    const s = video.seekable;
    if (s && s.length) {
      const dir = side < 0.5 ? -10 : 10;
      video.currentTime = Math.min(s.end(s.length - 1), Math.max(s.start(0), video.currentTime + dir));
      const h = $(dir < 0 ? 'hintL' : 'hintR');
      h.hidden = false;
      setTimeout(() => { h.hidden = true; }, 500);
    }
    lastTap = 0;
    return;
  }
  lastTap = now;
  tapTimer = setTimeout(() => {
    if (controls.classList.contains('hide')) pokeControls();
    else { controls.classList.add('hide'); stage.classList.add('hide-ui'); }
  }, 280);
});

/* ---------------- avvio ---------------- */
(async () => {
  try { await StatusBar.setBackgroundColor({ color: '#000000' }); } catch { /* browser */ }
  await loadAll(false);
  const savedName = store.get('lastName', null);
  const savedSrc = store.get('lastSource', null);
  const resume = savedName ? channels.find((c) => c.name === savedName && c.source === savedSrc) : null;
  if (resume) { currentId = resume.id; $('nowTitle').textContent = resume.name; renderList(); }
  pokeControls();
})();
