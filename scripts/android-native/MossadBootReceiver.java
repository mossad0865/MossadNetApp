package com.mousaad.networkapp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

public class MossadBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        if (!MossadBackgroundService.isEnabledInPrefs(context)) {
            return;
        }
        // Android 15 (API 35+) prohibits starting dataSync foreground services from BOOT_COMPLETED
        if (Build.VERSION.SDK_INT >= 35 && Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            return;
        }
        Intent serviceIntent = new Intent(context, MossadBackgroundService.class);
        serviceIntent.setAction(MossadBackgroundService.ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent);
            } else {
                context.startService(serviceIntent);
            }
        } catch (Exception ignored) {
        }
    }
}
