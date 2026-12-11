// Parser M3U con supporto a KODIPROP (ClearKey/Widevine), EXTVLCOPT, EXTHTTP e header "|k=v&k2=v2"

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
  url.slice(i + 1).split('&').forEach(p => {
    const j = p.indexOf('=');
    if (j > 0) headers[decodeURIComponent(p.slice(0, j))] = decodeURIComponent(p.slice(j + 1));
  });
  return { url: url.slice(0, i), headers };
}

let uid = 0;

export function parseM3U(text, source) {
  const out = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let cur = null;
  let group = '';

  const fresh = () => ({ headers: {}, drm: null });

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const attrs = parseAttrs(line);
      const comma = line.lastIndexOf(',');
      const name = (comma >= 0 ? line.slice(comma + 1).trim() : '') || attrs['tvg-name'] || 'Senza nome';
      cur = fresh();
      cur.name = name;
      cur.logo = attrs['tvg-logo'] || '';
      cur.group = attrs['group-title'] || group || 'Senza gruppo';
      continue;
    }
    if (line.startsWith('#EXTGRP:')) { group = line.slice(8).trim(); if (cur) cur.group = group; continue; }

    if (!cur) { if (!line.startsWith('#')) { /* url senza EXTINF */ cur = fresh(); cur.name = line; cur.logo = ''; cur.group = group || 'Senza gruppo'; } else continue; }

    if (line.startsWith('#KODIPROP:')) {
      const kv = line.slice(10);
      const i = kv.indexOf('=');
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1).trim();
      cur.drm = cur.drm || {};
      if (k.endsWith('license_type')) cur.drm.type = v.toLowerCase();
      else if (k.endsWith('license_key')) cur.drm.key = v;
      else if (k.endsWith('drm_legacy')) {
        // formato "org.w3.clearkey|kid:key"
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
      else if (k === 'http-referrer' || k === 'http-referer') cur.headers['Referer'] = v;
      else if (k === 'http-origin') cur.headers['Origin'] = v;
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
    // stile "url|drmScheme=clearkey&drmLicense=kid:key"
    const lk = Object.keys(cur.headers).find((k) => k.toLowerCase() === 'drmlicense');
    const sk = Object.keys(cur.headers).find((k) => k.toLowerCase() === 'drmscheme');
    if (lk) { cur.drm = cur.drm || {}; cur.drm.key = cur.headers[lk]; delete cur.headers[lk]; }
    if (sk) { cur.drm = cur.drm || {}; cur.drm.type = String(cur.headers[sk]).toLowerCase(); delete cur.headers[sk]; }
    if (cur.drm && !cur.drm.key) cur.drm = null;
    out.push({
      id: `${source.id}-${uid++}`,
      source: source.id,
      sourceName: source.name,
      name: cur.name,
      logo: cur.logo,
      group: cur.group,
      url,
      headers: cur.headers,
      drm: cur.drm
    });
    cur = null;
  }
  return out;
}
