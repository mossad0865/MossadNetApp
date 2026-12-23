package com.mousaad.networkapp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

public class MossadBackgroundService extends Service {
    public static final String PREFS_NAME = "mossad_net_prefs";
    public static final String PREF_BG_ENABLED = "bg_enabled";
    public static final String PREF_LAST_TITLE = "bg_title";
    public static final String PREF_LAST_BODY = "bg_body";

    public static final String ACTION_START = "com.mousaad.networkapp.action.START_BG";
    public static final String ACTION_UPDATE = "com.mousaad.networkapp.action.UPDATE_BG";
    public static final String ACTION_STOP = "com.mousaad.networkapp.action.STOP_BG";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";

    private static final String CHANNEL_ID = "mossad_bg_sync_channel";
    private static final int NOTIFICATION_ID = 4401;

    private static volatile boolean running = false;
    private PowerManager.WakeLock wakeLock = null;

    public static boolean isRunning() {
        return running;
    }

    public static boolean isEnabledInPrefs(Context ctx) {
        if (ctx == null) return false;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getBoolean(PREF_BG_ENABLED, false);
    }

    public static void setEnabledInPrefs(Context ctx, boolean enabled) {
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(PREF_BG_ENABLED, enabled).apply();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            setEnabledInPrefs(this, false);
            running = false;
            releaseWakeLock();
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    stopForeground(STOP_FOREGROUND_REMOVE);
                } else {
                    stopForeground(true);
                }
            } catch (Exception ignored) {
            }
            stopSelf();
            return START_NOT_STICKY;
        }

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String defaultTitle = prefs.getString(PREF_LAST_TITLE, "Mossad Net يعمل في الخلفية");
        String defaultBody = prefs.getString(
                PREF_LAST_BODY,
                "المزامنة التلقائية مع Firebase والرد الفوري على العملاء نشطان"
        );

        String title = intent != null && intent.hasExtra(EXTRA_TITLE)
                ? intent.getStringExtra(EXTRA_TITLE)
                : defaultTitle;
        String body = intent != null && intent.hasExtra(EXTRA_BODY)
                ? intent.getStringExtra(EXTRA_BODY)
                : defaultBody;

        if (title == null || title.trim().isEmpty()) title = defaultTitle;
        if (body == null || body.trim().isEmpty()) body = defaultBody;

        prefs.edit()
                .putBoolean(PREF_BG_ENABLED, true)
                .putString(PREF_LAST_TITLE, title)
                .putString(PREF_LAST_BODY, body)
                .apply();

        Notification notification = buildNotification(title, body);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ex) {
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ignored) {
            }
        }

        acquireWakeLock();
        running = true;
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        // Keep foreground service running cleanly even if user swipes the task card from Recents
        if (isEnabledInPrefs(this)) {
            Intent keepAlive = new Intent(getApplicationContext(), MossadBackgroundService.class);
            keepAlive.setAction(ACTION_START);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    getApplicationContext().startForegroundService(keepAlive);
                } else {
                    getApplicationContext().startService(keepAlive);
                }
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        // Android 15+ (API 35+) enforces a 6-hour/24h limit on dataSync foreground services;
        // stopping cleanly here prevents RemoteServiceException crashes.
        running = false;
        releaseWakeLock();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }
        stopSelf(startId);
    }

    @Override
    public void onDestroy() {
        running = false;
        releaseWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        "المزامنة التلقائية في الخلفية",
                        NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("يحافظ على عمل المزامنة التلقائية مع Firebase والرد الفوري على طلبات العملاء في الخلفية");
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String title, String body) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags);

        int iconRes = getApplicationInfo().icon != 0
                ? getApplicationInfo().icon
                : android.R.drawable.stat_notify_sync;

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        builder.setContentTitle(title)
                .setContentText(body)
                .setSmallIcon(iconRes)
                .setOngoing(true)
                .setContentIntent(contentIntent);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }

        return builder.build();
    }

    private static final long WAKELOCK_TIMEOUT_MS = 10L * 60L * 1000L;

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MossadNet:BackgroundSync");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                // Bounded timeout prevents indefinite 24/7 CPU wake-lock battery drain
                wakeLock.acquire(WAKELOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }
}
