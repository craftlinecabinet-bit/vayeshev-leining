package com.craftline.vayeshev;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VAudioPlugin.class);
        registerPlugin(VDrillPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
