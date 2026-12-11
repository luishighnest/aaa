# StamPlayer IPTV – Android

App Capacitor (Vite + hls.js + dash.js) con le liste IPTV integrate in `src/playlists.js`.

## Compilare l'APK (sul tuo PC)

Requisiti: Node.js 18+, Android Studio (con SDK Android).

```
npm install
npx cap add android
npm run android      # build + sync + apre Android Studio
```

In Android Studio: Build > Build Bundle(s) / APK(s) > Build APK(s).
Oppure da terminale: `cd android && gradlew assembleDebug`
(APK in `android/app/build/outputs/apk/debug/`).

## Aggiungere/cambiare liste
Modifica `src/playlists.js` e rifai `npm run android`.

## Note
- `CapacitorHttp` è attivo: fetch/XHR passano dal layer nativo, quindi niente blocchi CORS su liste e segmenti.
- HLS (.m3u8) con hls.js, DASH (.mpd) con dash.js; ClearKey/Widevine da tag `#KODIPROP`.
- Header personalizzati (`#EXTVLCOPT`, `#EXTHTTP`, `url|Header=valore`) sono applicati alle richieste.
