package __APP_ID__;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

@OptIn(markerClass = UnstableApi.class)
public class NativePlayerActivity extends Activity {

    private ExoPlayer player;
    private PlayerView playerView;
    private TextView titleView;
    private TextView errorView;

    private String url = "";
    private String title = "";
    private JSONObject headers = new JSONObject();
    private String drmType = "";
    private String drmKey = "";

    private final List<String> mimes = new ArrayList<>();
    private int attempt = 0;

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 28) {
            getWindow().getAttributes().layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        url = nz(getIntent().getStringExtra("url"));
        title = nz(getIntent().getStringExtra("title"));
        drmType = nz(getIntent().getStringExtra("drmType"));
        drmKey = nz(getIntent().getStringExtra("drmKey"));
        try {
            headers = new JSONObject(nz(getIntent().getStringExtra("headers")).isEmpty() ? "{}" : getIntent().getStringExtra("headers"));
        } catch (Exception e) {
            headers = new JSONObject();
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(this);
        playerView.setUseController(true);
        playerView.setControllerShowTimeoutMs(3500);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS);
        root.addView(playerView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        titleView = new TextView(this);
        titleView.setText(title);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        titleView.setSingleLine(true);
        titleView.setPadding(dp(20), dp(14), dp(20), dp(24));
        titleView.setBackgroundColor(0x88000000);
        root.addView(titleView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        errorView = new TextView(this);
        errorView.setTextColor(0xFFFFB4C4);
        errorView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        errorView.setBackgroundColor(0xCC000000);
        errorView.setGravity(Gravity.CENTER);
        errorView.setPadding(dp(32), dp(24), dp(32), dp(24));
        errorView.setVisibility(View.GONE);
        errorView.setOnClickListener(v -> {
            attempt = 0;
            startPlayback();
        });
        root.addView(errorView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));

        setContentView(root);
        hideSystemUi();

        playerView.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) visibility ->
                titleView.setVisibility(visibility == View.VISIBLE ? View.VISIBLE : View.GONE));

        // ordine dei tentativi sul tipo di stream
        String low = url.toLowerCase();
        if (low.contains(".mpd")) {
            mimes.add(MimeTypes.APPLICATION_MPD);
        } else if (low.contains(".m3u8")) {
            mimes.add(MimeTypes.APPLICATION_M3U8);
        } else if (!drmKey.trim().isEmpty()) {
            mimes.add(MimeTypes.APPLICATION_MPD);
        } else {
            mimes.add(null);
            mimes.add(MimeTypes.APPLICATION_M3U8);
            mimes.add(MimeTypes.APPLICATION_MPD);
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (player == null) {
            attempt = 0;
            startPlayback();
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        releasePlayer();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemUi() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    private void releasePlayer() {
        if (player != null) {
            player.release();
            player = null;
        }
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private void showError(String msg) {
        errorView.setText(msg + "\n\n(tocca per riprovare)");
        errorView.setVisibility(View.VISIBLE);
    }

    private String hostOf() {
        try {
            return new URI(url).getHost();
        } catch (Exception e) {
            return url;
        }
    }

    /* ---------------- avvio riproduzione ---------------- */

    private void startPlayback() {
        errorView.setVisibility(View.GONE);
        releasePlayer();

        Map<String, String> hdr = new HashMap<>();
        String ua = null;
        Iterator<String> it = headers.keys();
        while (it.hasNext()) {
            String k = it.next();
            String v = headers.optString(k, "");
            if (k.equalsIgnoreCase("user-agent")) ua = v;
            else hdr.put(k, v);
        }

        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(20000)
                .setUserAgent(ua != null && !ua.isEmpty() ? ua : "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36")
                .setDefaultRequestProperties(hdr);

        DefaultMediaSourceFactory msf = new DefaultMediaSourceFactory(http);

        try {
            final DrmSessionManager drm = buildDrm(http);
            if (drm != null) {
                msf.setDrmSessionManagerProvider(mediaItem -> drm);
            }
        } catch (Exception e) {
            showError("Chiave DRM non valida.\n" + e.getMessage());
            return;
        }

        MediaItem.Builder mib = new MediaItem.Builder().setUri(url);
        String mime = mimes.get(Math.min(attempt, mimes.size() - 1));
        if (mime != null) mib.setMimeType(mime);

        player = new ExoPlayer.Builder(this).setMediaSourceFactory(msf).build();
        playerView.setPlayer(player);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(PlaybackException error) {
                handleError(error);
            }
        });
        player.setMediaItem(mib.build());
        player.prepare();
        player.setPlayWhenReady(true);
    }

    private void handleError(PlaybackException e) {
        if (e.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW && player != null) {
            player.seekToDefaultPosition();
            player.prepare();
            return;
        }
        int c = e.errorCode;
        boolean parsing = c == PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED
                || c == PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED
                || c == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED
                || c == PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED;
        if (parsing && attempt < mimes.size() - 1) {
            attempt++;
            startPlayback();
            return;
        }
        Throwable cause = e.getCause();
        String detail = cause != null ? cause.getClass().getSimpleName() + ": " + nz(cause.getMessage()) : "";
        String drm = drmKey.trim().isEmpty() ? "nessuno" : (drmType.isEmpty() ? "clearkey?" : drmType);
        showError("Impossibile riprodurre questo canale.\n\n"
                + "Canale: " + title + "\n"
                + "Host: " + hostOf() + "\n"
                + "DRM: " + drm + "\n"
                + "Errore: " + e.getErrorCodeName() + "\n"
                + detail);
    }

    /* ---------------- DRM ---------------- */

    private DrmSessionManager buildDrm(DefaultHttpDataSource.Factory http) throws Exception {
        String key = drmKey.trim();
        if (key.isEmpty()) return null;
        String t = drmType.toLowerCase();

        if (t.contains("widevine")) {
            return new DefaultDrmSessionManager.Builder()
                    .setUuidAndExoMediaDrmProvider(C.WIDEVINE_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                    .build(new HttpMediaDrmCallback(key, http));
        }

        if (key.toLowerCase().startsWith("http")) {
            return new DefaultDrmSessionManager.Builder()
                    .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                    .build(new HttpMediaDrmCallback(key, http));
        }

        String json = key.startsWith("{") ? normalizeJson(key) : buildClearKeyJson(key);
        return new DefaultDrmSessionManager.Builder()
                .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                .setMultiSession(true)
                .build(new LocalMediaDrmCallback(json.getBytes(StandardCharsets.UTF_8)));
    }

    private static String b64url(String s) {
        s = s.trim();
        String plain = s.replace("-", "");
        if (plain.matches("[0-9a-fA-F]{32}")) {
            byte[] b = new byte[16];
            for (int i = 0; i < 16; i++) {
                b[i] = (byte) Integer.parseInt(plain.substring(2 * i, 2 * i + 2), 16);
            }
            return Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
        }
        return s.replace('+', '-').replace('/', '_').replace("=", "");
    }

    private static String licenseJson(List<String[]> pairs) throws Exception {
        JSONArray arr = new JSONArray();
        for (String[] p : pairs) {
            JSONObject o = new JSONObject();
            o.put("kty", "oct");
            o.put("k", p[1]);
            o.put("kid", p[0]);
            arr.put(o);
        }
        JSONObject root = new JSONObject();
        root.put("keys", arr);
        root.put("type", "temporary");
        return root.toString();
    }

    private static String buildClearKeyJson(String key) throws Exception {
        List<String[]> pairs = new ArrayList<>();
        for (String part : key.split(",")) {
            int i = part.indexOf(':');
            if (i > 0) {
                String kid = part.substring(0, i).trim();
                String k = part.substring(i + 1).trim();
                if (!kid.isEmpty() && !k.isEmpty()) pairs.add(new String[]{b64url(kid), b64url(k)});
            }
        }
        if (pairs.isEmpty()) throw new Exception("formato atteso kid:key");
        return licenseJson(pairs);
    }

    private static String normalizeJson(String key) throws Exception {
        JSONObject j = new JSONObject(key);
        JSONArray keys = j.optJSONArray("keys");
        if (keys == null) throw new Exception("JSON senza keys");
        List<String[]> pairs = new ArrayList<>();
        for (int i = 0; i < keys.length(); i++) {
            JSONObject o = keys.getJSONObject(i);
            pairs.add(new String[]{b64url(o.getString("kid")), b64url(o.getString("k"))});
        }
        if (pairs.isEmpty()) throw new Exception("nessuna chiave");
        return licenseJson(pairs);
    }
}
