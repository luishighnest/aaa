# StamPlayer IPTV – Android

App Capacitor (Vite) con le liste IPTV in `src/playlists.js`.
Su Android i canali (HLS, DASH/MPD, ClearKey, Widevine) si riproducono con **ExoPlayer nativo**
(`native/`), nel browser di sviluppo con hls.js / dash.js.

## Build con GitHub Actions (consigliato)
Carica tutto il progetto su un repository GitHub (compresa la cartella `.github` e la cartella `native`).
La build parte da sola: l'APK è in Actions > ultima esecuzione > Artifacts.

## Build in locale
Requisiti: Node.js 18+, Android Studio.

```
npm install
npx cap add android      # solo la prima volta
npm run android          # build web + sync + patch player nativo + apre Android Studio
```
Poi in Android Studio: Build > Build APK(s).

## Aggiungere/cambiare liste
Modifica `src/playlists.js` e rifai la build.
