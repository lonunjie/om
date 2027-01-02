// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The "persistent" wake adapter (ADR-0152, ADR-0364): while alerts are on, a foreground service holds the person's Home's
 * wake sockets (om.relay.wake.v1) and, when one says something new was stored, shows one notice with no name, count or
 * text. What it is given, per mailbox, is the address, the routing label and the authentication frame the page would send
 * itself; these stay in memory only, so after the process ends alerts resume when OM is next opened.
 *
 * <p>For channels the person asked to be alerted about, it also reads their public pages about every half hour and shows the
 * same notice when one has changed (ADR-0364 amendment 2026-12-30). It opens nothing: only a digest of the bytes is kept.
 */
public final class WakeService extends Service {
  private static final String SOCKETS = "sockets";
  private static final String TITLE = "title";
  private static final String BODY = "body";
  private static final String LISTENING = "listening";
  private static final String PAGES = "pages";
  private static final String CHECK = "org.lonunjie.om.CHECK_PAGES";
  private static final int ONGOING = 1;
  private static final int ARRIVED = 2;
  private static final int MAX_SOCKETS = 16;
  static final String MESSAGES = "messages";
  private static final String OTHER = "other";

  /** The newest sequence seen per routing label, so that reconnecting does not repeat a notice. */
  private static final Map<String, Long> SEEN = new ConcurrentHashMap<>();

  private final List<WakeSocket> sockets = new ArrayList<>();
  private final ChannelPages pages = new ChannelPages(this::changed);
  private String title = "";
  private String body = "";
  private String listening = "";

  static Intent configure(Context context, JSONObject config) {
    return new Intent(context, WakeService.class)
        .putExtra(SOCKETS, String.valueOf(config.optJSONArray("sockets")))
        .putExtra(PAGES, String.valueOf(config.optJSONArray("pages")))
        .putExtra(TITLE, config.optString("title"))
        .putExtra(BODY, config.optString("body"))
        .putExtra(LISTENING, config.optString("listening"));
  }

  static void createChannels(Context context) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    manager.createNotificationChannel(new NotificationChannel(MESSAGES, context.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH));
    CallRinger.createChannel(context);
    manager.createNotificationChannel(new NotificationChannel(OTHER, context.getString(R.string.channel_other), NotificationManager.IMPORTANCE_LOW));
  }

  static void clearArrived(Context context) {
    context.getSystemService(NotificationManager.class).cancel(ARRIVED);
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if (intent == null) {
      stopSelf();
      return START_NOT_STICKY;
    }
    if (CallRinger.receive(intent)) {
      // Decline from the notification. With alerts off this start was for that alone.
      if (sockets.isEmpty() && pages.isEmpty()) stopSelf();
      return START_NOT_STICKY;
    }
    if (CHECK.equals(intent.getAction())) {
      // The phone may fall asleep again as soon as this returns, so it is kept awake while the pages are read, a minute at most.
      PowerManager.WakeLock awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "om:pages");
      awake.setReferenceCounted(false);
      awake.acquire(60_000L);
      pages.check(() -> {
        if (awake.isHeld()) awake.release();
      });
      schedule();
      return START_NOT_STICKY;
    }
    createChannels(this);
    title = intent.getStringExtra(TITLE);
    body = intent.getStringExtra(BODY);
    listening = intent.getStringExtra(LISTENING);
    restoreForeground();
    // A call that is ringing keeps the foreground notification.
    CallRinger.serving(this);
    closeSockets();
    try {
      JSONArray list = new JSONArray(intent.getStringExtra(SOCKETS));
      for (int i = 0; i < list.length() && i < MAX_SOCKETS; i++) {
        JSONObject one = list.getJSONObject(i);
        WakeSocket socket = WakeSocket.open(one, this::stored);
        if (socket != null) sockets.add(socket);
      }
    } catch (JSONException e) {
      closeSockets();
    }
    pages.watch(intent.getStringExtra(PAGES));
    if (sockets.isEmpty() && pages.isEmpty()) stopSelf();
    else schedule();
    return START_NOT_STICKY;
  }

  /** The quiet notification a foreground service must show, also after a call has used its place. */
  void restoreForeground() {
    Notification ongoing = notice(OTHER, listening, null).setOngoing(true).build();
    if (Build.VERSION.SDK_INT >= 34) startForeground(ONGOING, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
    else startForeground(ONGOING, ongoing);
  }

  /** A socket's thread: {@code head} is the newest sequence the Home holds for this mailbox. */
  private void stored(String label, long head, boolean ready) {
    Long before = SEEN.put(label, head);
    // The first answer after turning alerts on only tells where the queue stands.
    boolean news = ready ? before != null && head > before : before == null || head > before;
    if (!news || MainActivity.visible) return;
    // It may be a call, which only the page can tell: the wake itself says nothing about what was stored (ADR-0472).
    CallRinger.wake(this);
    getSystemService(NotificationManager.class).notify(ARRIVED, notice(MESSAGES, title, body).setAutoCancel(true).build());
  }

  private void changed() {
    if (MainActivity.visible) return;
    getSystemService(NotificationManager.class).notify(ARRIVED, notice(MESSAGES, title, body).setAutoCancel(true).build());
  }

  private PendingIntent checkIntent() {
    return PendingIntent.getService(this, 1, new Intent(this, WakeService.class).setAction(CHECK), PendingIntent.FLAG_IMMUTABLE);
  }

  /** The next look. Inexact, and allowed while the phone rests; Android may make it later. */
  private void schedule() {
    AlarmManager alarms = getSystemService(AlarmManager.class);
    if (pages.isEmpty()) alarms.cancel(checkIntent());
    else alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + AlarmManager.INTERVAL_HALF_HOUR, checkIntent());
  }

  private Notification.Builder notice(String channel, String heading, String text) {
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    Notification.Builder builder = new Notification.Builder(this, channel)
        .setSmallIcon(R.drawable.ic_notice)
        .setContentTitle(heading)
        .setContentIntent(open)
        .setVisibility(Notification.VISIBILITY_PUBLIC);
    if (text != null) builder.setContentText(text);
    return builder;
  }

  private void closeSockets() {
    for (WakeSocket socket : sockets) socket.close();
    sockets.clear();
  }

  @Override
  public void onDestroy() {
    CallRinger.serving(null);
    getSystemService(AlarmManager.class).cancel(checkIntent());
    pages.close();
    closeSockets();
    super.onDestroy();
  }
}
