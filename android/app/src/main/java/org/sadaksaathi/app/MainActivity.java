package org.sadaksaathi.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ListenerPlugin.class); // must come before super.onCreate
        registerPlugin(RidePlugin.class);
        super.onCreate(savedInstanceState);

        // Capacitor does not handle the Back button itself, so without this every press closes the app.
        // Ask the web app first: it closes a page, steps back in the report flow or returns to the Report tab.
        // Only when it has nothing left to go back to does the app leave.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                final WebView web = getBridge() == null ? null : getBridge().getWebView();
                if (web == null) { moveTaskToBack(true); return; }
                web.evaluateJavascript(
                    "(function(){try{return window.SadakBack?window.SadakBack():false}catch(e){return false}})()",
                    value -> { if (!"true".equals(value)) moveTaskToBack(true); });
            }
        });
    }
}
