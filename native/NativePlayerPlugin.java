package __APP_ID__;

import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackGroup;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.AspectRatioFrameLayout;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/**
 * ExoPlayer "dietro" la WebView: il video viene disegnato in un rettangolo nativo posizionato
 * sotto la pagina web (trasparente in quel punto), così la grafica e i controlli restano quelli dell'app.
 */
@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {

    private static class TrackRef {
        final TrackGroup group;
        final int index;

        TrackRef(TrackGroup g, int i) {
            group = g;
            index = i;
        }
    }

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final List<TrackRef> qualityRefs = new ArrayList<>();
    private final List<String> mimes = new ArrayList<>();

    private ExoPlayer player;
    private FrameLayout nativeLayer;
    private FrameLayout holder;
    private AspectRatioFrameLayout arfl;
    private TextureView textureView;

    private String url = "";
    private String title = "";
    private JSONObject headers = new JSONObject();
    private String drmType = "";
    private String drmKey = "";
    private int attempt = 0;
    private boolean muted = false;
    private boolean fill = false;

    private double rx = 0, ry = 0, rw = 1, rh = 1;

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            pushState();
            ui.postDelayed(this, 500);
        }
    };

    /* ====================== metodi chiamati da JS ====================== */

    @PluginMethod
    public void loadChannel(final PluginCall call) {
        final String u = call.getString("url");
        if (u == null || u.trim().isEmpty()) {
            call.reject("url mancante");
            return;
        }
        url = u.trim();
        title = call.getString("title", "");
        drmType = call.getString("drmType", "");
        drmKey = call.getString("drmKey", "");
        JSObject h = call.getObject("headers");
        headers = h != null ? h : new JSObject();

        mimes.clear();
        String low = url.toLowerCase();
        if (low.contains(".mpd")) {
            mimes.add(MimeTypes.APPLICATION_MPD);
        } else if (low.contains(".m3u8")) {
            mimes.add(MimeTypes.APPLICATION_M3U8);
        } else if (drmKey != null && !drmKey.trim().isEmpty()) {
            mimes.add(MimeTypes.APPLICATION_MPD);
        } else {
            mimes.add(null);
            mimes.add(MimeTypes.APPLICATION_M3U8);
            mimes.add(MimeTypes.APPLICATION_MPD);
        }

        runUi(() -> {
            try {
                ensureView();
            } catch (Exception e) {
                call.reject("Vista nativa non creata: " + e.getMessage());
                return;
            }
            attempt = 0;
            startPlayback();
            call.resolve();
        });
    }

    @PluginMethod
    public void setRect(final PluginCall call) {
        Double x = call.getDouble("x", 0.0);
        Double y = call.getDouble("y", 0.0);
        Double w = call.getDouble("w", 1.0);
        Double h = call.getDouble("h", 1.0);
        rx = x == null ? 0 : x;
        ry = y == null ? 0 : y;
        rw = w == null ? 1 : w;
        rh = h == null ? 1 : h;
        runUi(() -> {
            applyRect();
            call.resolve();
        });
    }

    @PluginMethod
    public void resume(final PluginCall call) {
        runUi(() -> {
            if (player != null) {
                if (player.getPlaybackState() == Player.STATE_ENDED) player.seekToDefaultPosition();
                player.setPlayWhenReady(true);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void pause(final PluginCall call) {
        runUi(() -> {
            if (player != null) player.setPlayWhenReady(false);
            pushState();
            call.resolve();
        });
    }

    @PluginMethod
    public void seekTo(final PluginCall call) {
        final Double ms = call.getDouble("positionMs", 0.0);
        runUi(() -> {
            if (player != null && ms != null) player.seekTo(Math.max(0L, Math.round(ms)));
            call.resolve();
        });
    }

    @PluginMethod
    public void seekLive(final PluginCall call) {
        runUi(() -> {
            if (player != null) {
                player.seekToDefaultPosition();
                player.setPlayWhenReady(true);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void mute(final PluginCall call) {
        final Boolean m = call.getBoolean("muted", false);
        runUi(() -> {
            muted = m != null && m;
            if (player != null) player.setVolume(muted ? 0f : 1f);
            pushState();
            call.resolve();
        });
    }

    @PluginMethod
    public void setFit(final PluginCall call) {
        final Boolean f = call.getBoolean("fill", false);
        runUi(() -> {
            fill = f != null && f;
            if (arfl != null) {
                arfl.setResizeMode(fill ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM : AspectRatioFrameLayout.RESIZE_MODE_FIT);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setQuality(final PluginCall call) {
        final Integer idx = call.getInt("index", -1);
        runUi(() -> {
            if (player != null) {
                TrackSelectionParameters.Builder b = player.getTrackSelectionParameters().buildUpon();
                int i = idx == null ? -1 : idx;
                if (i < 0) {
                    b.clearOverridesOfType(C.TRACK_TYPE_VIDEO);
                } else if (i < qualityRefs.size()) {
                    TrackRef r = qualityRefs.get(i);
                    b.setOverrideForType(new TrackSelectionOverride(r.group, r.index));
                }
                player.setTrackSelectionParameters(b.build());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(final PluginCall call) {
        runUi(() -> {
            releasePlayer();
            if (holder != null) holder.setVisibility(View.GONE);
            call.resolve();
        });
    }

    /* ====================== ciclo di vita ====================== */

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        if (player != null) player.setPlayWhenReady(false);
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        releasePlayer();
    }

    /* ====================== vista nativa ====================== */

    private void runUi(Runnable r) {
        getActivity().runOnUiThread(r);
    }

    private void emit(String name, JSObject data) {
        notifyListeners(name, data);
    }

    private void ensureView() throws Exception {
        if (holder != null) return;
        WebView wv = getBridge().getWebView();
        if (!(wv.getParent() instanceof ViewGroup)) throw new Exception("WebView senza contenitore");
        ViewGroup parent = (ViewGroup) wv.getParent();

        nativeLayer = new FrameLayout(getContext());
        nativeLayer.setBackgroundColor(Color.BLACK);

        holder = new FrameLayout(getContext());
        holder.setBackgroundColor(Color.BLACK);

        arfl = new AspectRatioFrameLayout(getContext());
        arfl.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);

        textureView = new TextureView(getContext());
        arfl.addView(textureView, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        holder.addView(arfl, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        nativeLayer.addView(holder, new FrameLayout.LayoutParams(1, 1));

        // indice 0 = dietro la WebView
        parent.addView(nativeLayer, 0, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        wv.setBackgroundColor(Color.TRANSPARENT);
        applyRect();
    }

    private void applyRect() {
        if (holder == null) return;
        float d = getContext().getResources().getDisplayMetrics().density;
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                Math.max(1, Math.round((float) rw * d)),
                Math.max(1, Math.round((float) rh * d)));
        lp.leftMargin = Math.round((float) rx * d);
        lp.topMargin = Math.round((float) ry * d);
        holder.setLayoutParams(lp);
    }

    /* ====================== riproduzione ====================== */

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private String hostOf() {
        try {
            return new URI(url).getHost();
        } catch (Exception e) {
            return url;
        }
    }

    private void releasePlayer() {
        ui.removeCallbacks(ticker);
        if (player != null) {
            player.release();
            player = null;
        }
        try {
            getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Exception ignored) {
        }
    }

    private void sendError(String msg, String detail) {
        JSObject o = new JSObject();
        o.put("message", msg);
        o.put("detail", detail);
        emit("error", o);
    }

    private void startPlayback() {
        releasePlayer();
        holder.setVisibility(View.VISIBLE);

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
            sendError("Chiave DRM non valida.", nz(e.getMessage()));
            return;
        }

        MediaItem.Builder mib = new MediaItem.Builder().setUri(url);
        String mime = mimes.get(Math.min(attempt, mimes.size() - 1));
        if (mime != null) mib.setMimeType(mime);

        player = new ExoPlayer.Builder(getContext()).setMediaSourceFactory(msf).build();
        player.setVideoTextureView(textureView);
        player.setVolume(muted ? 0f : 1f);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(PlaybackException error) {
                handleError(error);
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                pushState();
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                pushState();
            }

            @Override
            public void onVideoSizeChanged(VideoSize vs) {
                if (arfl != null && vs.height > 0 && vs.width > 0) {
                    arfl.setAspectRatio(vs.width * vs.pixelWidthHeightRatio / vs.height);
                }
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                pushTracks();
            }
        });
        arfl.setResizeMode(fill ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM : AspectRatioFrameLayout.RESIZE_MODE_FIT);
        player.setMediaItem(mib.build());
        player.prepare();
        player.setPlayWhenReady(true);
        getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        ui.removeCallbacks(ticker);
        ui.post(ticker);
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
        String drm = nz(drmKey).trim().isEmpty() ? "nessuno" : (nz(drmType).isEmpty() ? "clearkey?" : drmType);
        sendError("Impossibile riprodurre questo canale.",
                "Canale: " + title + "\nHost: " + hostOf() + "\nDRM: " + drm
                        + "\nErrore: " + e.getErrorCodeName() + (detail.isEmpty() ? "" : "\n" + detail));
    }

    /* ====================== stato verso JS ====================== */

    private void pushState() {
        if (player == null) return;
        long pos = Math.max(0L, player.getCurrentPosition());
        long dur = player.getDuration();
        long off = player.getCurrentLiveOffset();
        long end;
        if (dur != C.TIME_UNSET && dur > 0) end = dur;
        else if (off != C.TIME_UNSET) end = pos + Math.max(0L, off);
        else end = pos;

        JSObject s = new JSObject();
        s.put("positionMs", pos);
        s.put("endMs", end);
        s.put("playing", player.isPlaying());
        s.put("playWhenReady", player.getPlayWhenReady());
        s.put("buffering", player.getPlaybackState() == Player.STATE_BUFFERING);
        s.put("ended", player.getPlaybackState() == Player.STATE_ENDED);
        s.put("muted", muted);
        emit("state", s);
    }

    private void pushTracks() {
        qualityRefs.clear();
        JSArray arr = new JSArray();
        if (player != null) {
            Tracks tracks = player.getCurrentTracks();
            for (Tracks.Group g : tracks.getGroups()) {
                if (g.getType() != C.TRACK_TYPE_VIDEO) continue;
                for (int i = 0; i < g.length; i++) {
                    if (!g.isTrackSupported(i)) continue;
                    Format f = g.getTrackFormat(i);
                    String label = f.height > 0 ? f.height + "p" : (f.bitrate > 0 ? (f.bitrate / 1000) + " kbps" : "Video");
                    qualityRefs.add(new TrackRef(g.getMediaTrackGroup(), i));
                    JSObject o = new JSObject();
                    o.put("index", qualityRefs.size() - 1);
                    o.put("label", label);
                    o.put("height", f.height);
                    arr.put(o);
                }
            }
        }
        JSObject ev = new JSObject();
        ev.put("qualities", arr);
        emit("tracks", ev);
    }

    /* ====================== DRM ====================== */

    private DrmSessionManager buildDrm(DefaultHttpDataSource.Factory http) throws Exception {
        String key = nz(drmKey).trim();
        if (key.isEmpty()) return null;
        String t = nz(drmType).toLowerCase();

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
