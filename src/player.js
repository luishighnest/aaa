import Hls from 'hls.js';
import * as dashNs from 'dashjs';

const dash = dashNs.MediaPlayer ? dashNs : (dashNs.default || dashNs);
const MediaPlayer = dash.MediaPlayer;

/* ---------- ClearKey: normalizzazione chiavi ---------- */
function toB64Url(s) {
  s = String(s).trim();
  const plain = s.replace(/-/g, '');
  if (/^[0-9a-fA-F]{32}$/.test(plain)) {
    const bytes = plain.match(/.{2}/g).map((h) => parseInt(h, 16));
    s = btoa(String.fromCharCode(...bytes));
  }
  return s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Restituisce { protData, count } oppure null
export function buildProtection(drm) {
  if (!drm || !drm.key) return null;
  const type = (drm.type || '').toLowerCase();
  const key = drm.key.trim();

  if (type.includes('widevine')) {
    return { protData: { 'com.widevine.alpha': { serverURL: key } }, count: 0 };
  }
  if (type.includes('playready')) {
    return { protData: { 'com.microsoft.playready': { serverURL: key } }, count: 0 };
  }

  // ClearKey (anche quando il tipo non è dichiarato ma la chiave ha il formato kid:key)
  const looksClear = type.includes('clearkey') || type === '' || /^[^:\s]+:[^:\s]+/.test(key) || key.startsWith('{');
  if (!looksClear) return null;

  if (/^https?:\/\//i.test(key)) {
    return { protData: { 'org.w3.clearkey': { serverURL: key } }, count: 0 };
  }

  const clearkeys = {};
  if (key.startsWith('{')) {
    try {
      const j = JSON.parse(key);
      (j.keys || []).forEach((x) => { if (x.kid && x.k) clearkeys[toB64Url(x.kid)] = toB64Url(x.k); });
    } catch { return null; }
  } else {
    key.split(',').forEach((pair) => {
      const i = pair.indexOf(':');
      if (i > 0) {
        const kid = pair.slice(0, i);
        const k = pair.slice(i + 1);
        if (kid && k) clearkeys[toB64Url(kid)] = toB64Url(k);
      }
    });
  }
  const count = Object.keys(clearkeys).length;
  return count ? { protData: { 'org.w3.clearkey': { clearkeys } }, count } : null;
}

function hostOf(url) { try { return new URL(url).host; } catch { return url.slice(0, 40); } }

export class Player {
  constructor(video, hooks = {}) {
    this.video = video;
    this.hooks = hooks; // { onError(msg, detail), onQualities(list) }
    this.hls = null;
    this.dash = null;
    this.kind = null;
    this.qualities = [];
  }

  _fail(msg, extra) {
    const ch = this.channel || {};
    const drm = ch.drm ? `${ch.drm.type || '(tipo non indicato)'} · chiave: ${ch.drm.key ? 'sì' : 'no'}` : 'nessuno';
    const detail = [`Canale: ${ch.name || '-'}`, `Host: ${hostOf(ch.url || '')}`, `Tipo: ${this.kind || '-'}`, `DRM: ${drm}`, extra ? `Dettaglio: ${extra}` : null].filter(Boolean).join('\n');
    this.hooks.onError && this.hooks.onError(msg, detail);
  }

  destroy() {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    if (this.dash) { try { this.dash.destroy ? this.dash.destroy() : this.dash.reset(); } catch { /* ignora */ } this.dash = null; }
    this.video.removeAttribute('src');
    this.video.load();
    this.qualities = [];
    this.kind = null;
  }

  load(ch) {
    this.destroy();
    this.channel = ch;
    const isDash = /\.mpd(\?|$|#|\/)/i.test(ch.url) || /manifest_type=mpd|format=mpd/i.test(ch.url) || !!ch.drm;
    if (isDash) this._loadDash(ch);
    else this._loadHls(ch, true);
  }

  _loadHls(ch, allowDashFallback) {
    const headers = ch.headers || {};
    const hasHeaders = Object.keys(headers).length > 0;

    if (Hls.isSupported()) {
      this.kind = 'hls';
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 30,
        liveSyncDurationCount: 3,
        xhrSetup: hasHeaders ? (xhr) => {
          for (const [k, v] of Object.entries(headers)) { try { xhr.setRequestHeader(k, v); } catch { /* header vietato */ } }
        } : undefined
      });
      this.hls = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        this.qualities = data.levels.map((l, i) => ({ index: i, label: l.height ? `${l.height}p` : `${Math.round(l.bitrate / 1000)} kbps` }));
        this.hooks.onQualities && this.hooks.onQualities(this.qualities, -1);
        this.video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
        if (data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR && allowDashFallback) { this._loadDash(ch); return; }
        const code = data.response && data.response.code;
        this._fail('Impossibile riprodurre questo canale.', `${data.details}${code ? ' (HTTP ' + code + ')' : ''}`);
      });
      hls.loadSource(ch.url);
      hls.attachMedia(this.video);
    } else if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
      this.kind = 'native';
      this.video.src = ch.url;
      this.video.play().catch(() => {});
    } else {
      this._fail('Formato non supportato.');
    }
  }

  _loadDash(ch) {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    if (!MediaPlayer) { this._fail('dash.js non disponibile.'); return; }
    this.kind = 'dash';
    const headers = ch.headers || {};
    const player = MediaPlayer().create();
    this.dash = player;

    player.updateSettings({
      debug: { logLevel: 1 },
      streaming: {
        buffer: { fastSwitchEnabled: true },
        retryAttempts: { MPD: 2 },
        protection: { keepProtectionMediaKeys: false }
      }
    });

    if (Object.keys(headers).length) {
      player.extend('RequestModifier', () => ({
        modifyRequestHeader(xhr) {
          for (const [k, v] of Object.entries(headers)) { try { xhr.setRequestHeader(k, v); } catch { /* ignora */ } }
          return xhr;
        },
        modifyRequestURL(url) { return url; }
      }), true);
    }

    const prot = buildProtection(ch.drm);
    if (ch.drm && !prot) {
      this._fail('Chiave DRM non riconosciuta.', `license_key: ${String(ch.drm.key || '').slice(0, 60)}`);
      return;
    }

    // ordine consigliato: initialize senza sorgente, protezione, poi attachSource
    player.initialize(this.video, null, true);
    if (prot) player.setProtectionData(prot.protData);

    player.on('streamInitialized', () => {
      const list = player.getBitrateInfoListFor('video') || [];
      this.qualities = list.map((b, i) => ({ index: i, label: b.height ? `${b.height}p` : `${Math.round(b.bitrate / 1000)} kbps` }));
      this.hooks.onQualities && this.hooks.onQualities(this.qualities, -1);
    });
    player.on('error', (e) => {
      const err = (e && e.error) || {};
      const msg = typeof err === 'string' ? err : (err.message || '');
      this._fail('Impossibile riprodurre questo canale (DASH).', `${err.code ? 'codice ' + err.code + ' · ' : ''}${msg}`.slice(0, 200));
    });

    player.attachSource(ch.url);
  }

  setQuality(index) {
    if (this.kind === 'hls' && this.hls) {
      this.hls.currentLevel = index; // -1 = auto
    } else if (this.kind === 'dash' && this.dash) {
      if (index === -1) {
        this.dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: true } } } });
      } else {
        this.dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });
        this.dash.setQualityFor('video', index);
      }
    }
  }

  // Posizione "live edge" in secondi (null se non disponibile)
  liveEdge() {
    const s = this.video.seekable;
    return s && s.length ? s.end(s.length - 1) : null;
  }
}
