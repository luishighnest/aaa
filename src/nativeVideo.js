import { registerPlugin } from '@capacitor/core';

export const NativePlayer = registerPlugin('NativePlayer');

// Oggetto che si comporta come un <video> (le parti usate dall'interfaccia) ma comanda ExoPlayer nativo.
// L'interfaccia web resta identica: legge posizione/stato da qui e invia i comandi al plugin.
export class NativeVideo extends EventTarget {
  constructor() {
    super();
    this.paused = true;
    this.volume = 1;
    this._muted = false;
    this._pos = 0;
    this._end = 0;
    this._buffering = false;
    this._playing = false;
    this.classList = {
      toggle: (name, on) => { if (name === 'fill') NativePlayer.setFit({ fill: !!on }); }
    };
    NativePlayer.addListener('state', (s) => this._onState(s));
  }

  get currentTime() { return this._pos; }
  set currentTime(sec) {
    this._pos = sec;
    NativePlayer.seekTo({ positionMs: Math.round(sec * 1000) });
  }

  get muted() { return this._muted; }
  set muted(v) {
    this._muted = !!v;
    NativePlayer.mute({ muted: this._muted });
    this._emit('volumechange');
  }

  get seekable() {
    const e = this._end;
    return { length: e > 0 ? 1 : 0, start: () => 0, end: () => e };
  }

  play() { NativePlayer.resume(); return Promise.resolve(); }
  pause() { NativePlayer.pause(); }
  requestPictureInPicture() { return Promise.reject(new Error('non disponibile')); }

  _emit(name) { this.dispatchEvent(new Event(name)); }

  _onState(s) {
    this._pos = (s.positionMs || 0) / 1000;
    this._end = (s.endMs || 0) / 1000;

    const paused = !s.playWhenReady;
    if (paused !== this.paused) { this.paused = paused; this._emit(paused ? 'pause' : 'play'); }

    const m = !!s.muted;
    if (m !== this._muted) { this._muted = m; this._emit('volumechange'); }

    if (s.buffering && !this._buffering) { this._buffering = true; this._emit('waiting'); }
    if (!s.buffering && this._buffering) { this._buffering = false; this._emit('canplay'); }

    if (s.playing && !this._playing) { this._playing = true; this._emit('playing'); }
    if (!s.playing) this._playing = false;
  }
}
