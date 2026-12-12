// Lettore liste: JSON (es. {"Gruppo":[{name, mpd, key, ua, ...}]}) e M3U
// con KODIPROP, EXTVLCOPT, EXTHTTP, header "|k=v&k2=v2" e chiavi ClearKey trovate ovunque nel blocco.

let uid = 0;

/* ---------------- utilità ---------------- */
function parseAttrs(line) {
  const attrs = {};
  const re = /([\w-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(line))) attrs[m[1].toLowerCase()] = m[2];
  return attrs;
}

function splitPipeHeaders(url) {
  const i = url.indexOf('|');
  if (i === -1) return { url, headers: {} };
  const headers = {};
  url.slice(i + 1).split('&').forEach((p) => {
    const j = p.indexOf('=');
    if (j > 0) {
      try { headers[decodeURIComponent(p.slice(0, j))] = decodeURIComponent(p.slice(j + 1)); }
      catch { headers[p.slice(0, j)] = p.slice(j + 1); }
    }
  });
  return { url: url.slice(0, i), headers };
}

// Cerca una coppia ClearKey "kid:key" (32 hex : 32 hex) oppure kid=...&key=... in un testo
function findClearKey(text) {
  let m = /([0-9a-fA-F]{32})\s*[:=]\s*([0-9a-fA-F]{32})/.exec(text);
  if (m) return `${m[1]}:${m[2]}`;
  const kid = /[?&;"' ]kid=([0-9a-fA-F]{32})/i.exec(text);
  const key = /[?&;"' ]key=([0-9a-fA-F]{32})/i.exec(text);
  if (kid && key) return `${kid[1]}:${key[1]}`;
  return null;
}

/* ---------------- JSON ---------------- */
const URL_FIELDS = ['mpd', 'url', 'hls', 'm3u8', 'stream', 'link', 'src'];
const WRAPPERS = new Set(['channels', 'items', 'events', 'list', 'data', 'streams']);

function keyToString(k) {
  if (!k) return '';
  if (typeof k === 'string') return k.trim();
  if (Array.isArray(k)) {
    return k.map((x) => (x && typeof x === 'object' ? `${x.kid}:${x.k || x.key}` : String(x))).join(',');
  }
  if (typeof k === 'object') {
    if (Array.isArray(k.keys)) return keyToString(k.keys);
    return Object.entries(k).map(([kid, key]) => `${kid}:${key}`).join(',');
  }
  return '';
}

function fromJson(data, source) {
  const out = [];

  const push = (it, group) => {
    const url = URL_FIELDS.map((f) => it[f]).find((v) => typeof v === 'string' && v.trim());
    if (!url) return;
    const headers = it.headers && typeof it.headers === 'object' ? { ...it.headers } : {};
    const ua = it.ua || it.user_agent || it.useragent || it['user-agent'];
    if (ua) headers['User-Agent'] = ua;
    const ref = it.referer || it.referrer;
    if (ref) headers.Referer = ref;
    if (it.origin) headers.Origin = it.origin;

    let drm = null;
    const k = keyToString(it.key || it.keys || it.clearkey || it.license_key || it.drmLicense || it.drm_key);
    if (k) drm = { type: String(it.license_type || it.drm_type || it.drm || '').toLowerCase().replace(/^true$/, ''), key: k };

    out.push({
      id: `${source.id}-${uid++}`,
      source: source.id,
      sourceName: source.name,
      name: String(it.name || it.title || 'Senza nome'),
      logo: it.image || it.logo || it.icon || '',
      group: String(group || it.group || it.category || 'Canali'),
      url: url.trim(),
      headers,
      drm,
      start: it.start || ''
    });
  };

  const isItem = (x) => x && typeof x === 'object' && !Array.isArray(x) && URL_FIELDS.some((f) => typeof x[f] === 'string');

  const walk = (node, group) => {
    if (Array.isArray(node)) {
      node.forEach((x) => { if (isItem(x)) push(x, x.group || group); else walk(x, group); });
    } else if (node && typeof node === 'object') {
      if (isItem(node)) { push(node, node.group || group); return; }
      for (const [k, v] of Object.entries(node)) walk(v, WRAPPERS.has(k.toLowerCase()) ? group : k);
    }
  };

  walk(data, '');
  return out;
}

/* ---------------- M3U ---------------- */
export function parseM3U(text, source) {
  const out = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let cur = null;
  let group = '';

  const fresh = () => ({ headers: {}, drm: null, raw: [] });

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const attrs = parseAttrs(line);
      const comma = line.lastIndexOf(',');
      cur = fresh();
      cur.raw.push(line);
      cur.name = (comma >= 0 ? line.slice(comma + 1).trim() : '') || attrs['tvg-name'] || 'Senza nome';
      cur.logo = attrs['tvg-logo'] || '';
      cur.group = attrs['group-title'] || group || 'Senza gruppo';
      continue;
    }
    if (line.startsWith('#EXTGRP:')) { group = line.slice(8).trim(); if (cur) cur.group = group; continue; }

    if (!cur) {
      if (line.startsWith('#')) continue;
      cur = fresh();
      cur.name = line;
      cur.logo = '';
      cur.group = group || 'Senza gruppo';
    }
    cur.raw.push(line);

    if (line.startsWith('#KODIPROP:')) {
      const kv = line.slice(10);
      const i = kv.indexOf('=');
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1).trim();
      cur.drm = cur.drm || {};
      if (k.endsWith('license_type')) cur.drm.type = v.toLowerCase();
      else if (k.endsWith('license_key')) cur.drm.key = v;
      else if (k.endsWith('drm_legacy')) {
        const p = v.indexOf('|');
        if (p > 0) { cur.drm.type = v.slice(0, p).toLowerCase(); cur.drm.key = v.slice(p + 1); }
      }
      continue;
    }
    if (line.startsWith('#EXTVLCOPT:')) {
      const kv = line.slice(11);
      const i = kv.indexOf('=');
      const k = kv.slice(0, i).toLowerCase();
      const v = kv.slice(i + 1);
      if (k === 'http-user-agent') cur.headers['User-Agent'] = v;
      else if (k === 'http-referrer' || k === 'http-referer') cur.headers.Referer = v;
      else if (k === 'http-origin') cur.headers.Origin = v;
      continue;
    }
    if (line.startsWith('#EXTHTTP:')) {
      try { Object.assign(cur.headers, JSON.parse(line.slice(9))); } catch { /* ignora */ }
      continue;
    }
    if (line.startsWith('#')) continue;

    // riga URL
    const { url, headers } = splitPipeHeaders(line);
    Object.assign(cur.headers, headers);
    const lk = Object.keys(cur.headers).find((k) => k.toLowerCase() === 'drmlicense');
    const sk = Object.keys(cur.headers).find((k) => k.toLowerCase() === 'drmscheme');
    if (lk) { cur.drm = cur.drm || {}; cur.drm.key = cur.headers[lk]; delete cur.headers[lk]; }
    if (sk) { cur.drm = cur.drm || {}; cur.drm.type = String(cur.headers[sk]).toLowerCase(); delete cur.headers[sk]; }
    if (cur.drm && !cur.drm.key) cur.drm = null;
    // ultima spiaggia: una coppia kid:key in qualsiasi riga del blocco o nell'URL
    if (!cur.drm) {
      const found = findClearKey(cur.raw.join('\n'));
      if (found) cur.drm = { type: 'clearkey', key: found };
    }

    out.push({
      id: `${source.id}-${uid++}`,
      source: source.id,
      sourceName: source.name,
      name: cur.name,
      logo: cur.logo,
      group: cur.group,
      url,
      headers: cur.headers,
      drm: cur.drm,
      start: ''
    });
    cur = null;
  }
  return out;
}

/* ---------------- ingresso unico ---------------- */
export function parsePlaylist(text, source) {
  const t = text.replace(/^﻿/, '').trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try { return fromJson(JSON.parse(t), source); } catch { return []; }
  }
  return parseM3U(text, source);
}
