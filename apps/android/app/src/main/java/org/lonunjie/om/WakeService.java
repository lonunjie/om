// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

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
 * text. It fetches nothing. What it is given, per mailbox, is the address, the routing label and the authentication frame
 * the page would send itself; these stay in memory only, so after the process ends alerts resume when OM is next opened.
 */
public final class WakeService extends Service {
  private static final String SOCKETS = "sockets";
  private static final String TITLE = "title";
  private static final String BODY = "body";
  private static final String LISTENING = "listening";
  private static final int ONGOING = 1;
  private static final int ARRIVED = 2;
  private static final int MAX_SOCKETS = 16;
  static final String MESSAGES = "messages";
  private static final String CALLS = "calls";
  private static final String OTHER = "other";

  /** The newest sequence seen per routing label, so that reconnecting does not repeat a notice. */
  private static final Map<String, Long> SEEN = new ConcurrentHashMap<>();

  private final List<WakeSocket> sockets = new ArrayList<>();
  private String title = "";
  private String body = "";

  static Intent configure(Context context, JSONObject config) {
    return new Intent(context, WakeService.class)
        .putExtra(SOCKETS, String.valueOf(config.optJSONArray("sockets")))
        .putExtra(TITLE, config.optString("title"))
        .putExtra(BODY, config.optString("body"))
        .putExtra(LISTENING, config.optString("listening"));
  }

  static void createChannels(Context context) {
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    manager.createNotificationChannel(new NotificationChannel(MESSAGES, context.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH));
    manager.createNotificationChannel(new NotificationChannel(CALLS, context.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH));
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
    createChannels(this);
    title = intent.getStringExtra(TITLE);
    body = intent.getStringExtra(BODY);
    Notification ongoing = notice(OTHER, intent.getStringExtra(LISTENING), null).setOngoing(true).build();
    if (Build.VERSION.SDK_INT >= 34) startForeground(ONGOING, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
    else startForeground(ONGOING, ongoing);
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
    if (sockets.isEmpty()) stopSelf();
    return START_NOT_STICKY;
  }

  /** A socket's thread: {@code head} is the newest sequence the Home holds for this mailbox. */
  private void stored(String label, long head, boolean ready) {
    Long before = SEEN.put(label, head);
    // The first answer after turning alerts on only tells where the queue stands.
    boolean news = ready ? before != null && head > before : before == null || head > before;
    if (!news || MainActivity.visible) return;
    getSystemService(NotificationManager.class).notify(ARRIVED, notice(MESSAGES, title, body).setAutoCancel(true).build());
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
    closeSockets();
    super.onDestroy();
  }
}
