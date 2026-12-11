package org.sadaksaathi.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ListenerPlugin.class); // must come before super.onCreate
        registerPlugin(RidePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
