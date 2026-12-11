import Hls from 'hls.js';
import * as dashNs from 'dashjs';

const MediaPlayer = dashNs.MediaPlayer || (dashNs.default && dashNs.default.MediaPlayer);

function hexToB64Url(hex) {
  const bytes = hex.match(/.{1,2}/g).map(h => parseInt(h, 16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Converte la license_key di KODIPROP in protectionData per dash.js
function buildProtection(drm) {
  if (!drm || !drm.key) return null;
  const type = (drm.type || '').toLowerCase();
  if (type.includes('clearkey')) {
    const clearkeys = {};
    const k = drm.key.trim();
    if (k.startsWith('{')) {
      try {
        const j = JSON.parse(k);
        (j.keys || []).forEach(x => { clearkeys[x.kid] = x.k; });
      } catch { return null; }
    } else {
      k.split(',').forEach(pair => {
        const [kid, key] = pair.split(':');
        if (kid && key) clearkeys[hexToB64Url(kid.replace(/-/g, ''))] = hexToB64Url(key);
      });
    }
    return Object.keys(clearkeys).length ? { 'org.w3.clearkey': { clearkeys } } : null;
  }
  if (type.includes('widevine')) return { 'com.widevine.alpha': { serverURL: drm.key } };
  return null;
}

export class Player {
  constructor(video, hooks = {}) {
    this.video = video;
    this.hooks = hooks; // { onError, onQualities, onLoading }
    this.hls = null;
    this.dash = null;
    this.kind = null;
    this.qualities = [];
  }

  destroy() {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    if (this.dash) { this.dash.reset(); this.dash = null; }
    this.video.removeAttribute('src');
    this.video.load();
    this.qualities = [];
    this.kind = null;
  }

  load(ch) {
    this.destroy();
    this.channel = ch;
    const isDash = /\.mpd(\?|$|#)/i.test(ch.url) || !!ch.drm;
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
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR && allowDashFallback) {
          this._loadDash(ch); return;
        }
        this.hooks.onError && this.hooks.onError('Impossibile riprodurre questo canale.');
      });
      hls.loadSource(ch.url);
      hls.attachMedia(this.video);
    } else if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
      this.kind = 'native';
      this.video.src = ch.url;
      this.video.play().catch(() => {});
    } else {
      this.hooks.onError && this.hooks.onError('Formato non supportato.');
    }
  }

  _loadDash(ch) {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    if (!MediaPlayer) { this.hooks.onError && this.hooks.onError('dash.js non disponibile.'); return; }
    this.kind = 'dash';
    const headers = ch.headers || {};
    const player = MediaPlayer().create();
    this.dash = player;

    player.updateSettings({ streaming: { buffer: { fastSwitchEnabled: true }, retryAttempts: { MPD: 3 } } });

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
    if (prot) player.setProtectionData(prot);

    player.on('streamInitialized', () => {
      const list = player.getBitrateInfoListFor('video') || [];
      this.qualities = list.map((b, i) => ({ index: i, label: b.height ? `${b.height}p` : `${Math.round(b.bitrate / 1000)} kbps` }));
      this.hooks.onQualities && this.hooks.onQualities(this.qualities, -1);
    });
    player.on('error', (e) => {
      const code = e && e.error && e.error.code;
      this.hooks.onError && this.hooks.onError(`Errore DASH${code ? ' (' + code + ')' : ''}: impossibile riprodurre.`);
    });
    player.initialize(this.video, ch.url, true);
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
