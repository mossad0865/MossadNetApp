package com.mousaad.networkapp;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MousaadNetworkPlugin.class);
        super.onCreate(savedInstanceState);

        // Intercept Android hardware back button and gesture edge-swipe-back
        // so the web app manages in-app history and double-swipe-to-exit gracefully.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().post(() ->
                        bridge.getWebView().evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('mousaad:android-back'));",
                            null
                        )
                    );
                } else {
                    finish();
                }
            }
        });
    }
}
