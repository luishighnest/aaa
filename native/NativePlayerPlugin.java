package __APP_ID__;

import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {

    @PluginMethod
    public void play(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("url mancante");
            return;
        }
        Intent i = new Intent(getContext(), NativePlayerActivity.class);
        i.putExtra("url", url.trim());
        i.putExtra("title", call.getString("title", ""));
        JSObject h = call.getObject("headers");
        i.putExtra("headers", h != null ? h.toString() : "{}");
        i.putExtra("drmType", call.getString("drmType", ""));
        i.putExtra("drmKey", call.getString("drmKey", ""));
        getActivity().startActivity(i);
        call.resolve();
    }
}
