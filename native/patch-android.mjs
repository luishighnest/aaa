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

// 1) file Java
const pkgDir = path.join('android', 'app', 'src', 'main', 'java', ...appId.split('.'));
fs.mkdirSync(pkgDir, { recursive: true });
for (const f of ['MainActivity.java', 'NativePlayerPlugin.java', 'NativePlayerActivity.java']) {
  const src = fs.readFileSync(path.join('native', f), 'utf8').replace(/__APP_ID__/g, appId);
  fs.writeFileSync(path.join(pkgDir, f), src);
}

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

// 3) manifest: activity del player + traffico http
const manPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
let man = fs.readFileSync(manPath, 'utf8');
if (!man.includes('NativePlayerActivity')) {
  man = man.replace(
    '</application>',
    `    <activity
            android:name=".NativePlayerActivity"
            android:exported="false"
            android:configChanges="orientation|screenSize|keyboardHidden|smallestScreenSize|screenLayout|uiMode"
            android:theme="@style/Theme.AppCompat.NoActionBar" />
    </application>`
  );
}
if (!man.includes('usesCleartextTraffic')) {
  man = man.replace('<application', '<application android:usesCleartextTraffic="true"');
}
fs.writeFileSync(manPath, man);

console.log('Player nativo aggiunto a', appId);
