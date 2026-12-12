// Aggiunge il player nativo (ExoPlayer/media3) al progetto Android generato da `npx cap add android`.
// Idempotente: si può lanciare più volte.
import fs from 'node:fs';
import path from 'node:path';

const cfg = JSON.parse(fs.readFileSync('capacitor.config.json', 'utf8'));
const appId = cfg.appId;

if (!fs.existsSync('android')) {
  console.error('Cartella android non trovata: esegui prima "npx cap add android".');
  process.exit(1);
}

// 1) file Java (MainActivity + plugin). Il vecchio NativePlayerActivity non serve più.
const pkgDir = path.join('android', 'app', 'src', 'main', 'java', ...appId.split('.'));
fs.mkdirSync(pkgDir, { recursive: true });
for (const f of ['MainActivity.java', 'NativePlayerPlugin.java']) {
  const src = fs.readFileSync(path.join('native', f), 'utf8').replace(/__APP_ID__/g, appId);
  fs.writeFileSync(path.join(pkgDir, f), src);
}
fs.rmSync(path.join(pkgDir, 'NativePlayerActivity.java'), { force: true });

// 2) dipendenze media3
const gradlePath = path.join('android', 'app', 'build.gradle');
let gradle = fs.readFileSync(gradlePath, 'utf8');
if (!gradle.includes('androidx.media3')) {
  const V = '1.3.1';
  const deps = ['exoplayer', 'exoplayer-dash', 'exoplayer-hls', 'ui']
    .map((m) => `    implementation "androidx.media3:media3-${m}:${V}"`)
    .join('\n');
  gradle = gradle.replace(/dependencies\s*\{/, (m) => `${m}\n${deps}`);
  fs.writeFileSync(gradlePath, gradle);
}

// 3) manifest: niente più activity separata; traffico http consentito
const manPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
let man = fs.readFileSync(manPath, 'utf8');
man = man.replace(/\s*<activity\s+android:name="\.NativePlayerActivity"[\s\S]*?\/>/, '');
if (!man.includes('usesCleartextTraffic')) {
  man = man.replace('<application', '<application android:usesCleartextTraffic="true"');
}
fs.writeFileSync(manPath, man);

console.log('Player nativo (ExoPlayer dietro la WebView) aggiunto a', appId);
