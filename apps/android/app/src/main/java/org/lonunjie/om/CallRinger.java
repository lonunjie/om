// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Rings for an incoming call (ADR-0472). The page, which alone can decrypt, says who is calling and when to stop; this only
 * presents it. While OM is on screen it plays the phone's ringtone and vibrates; off screen it shows a notification with
 * Answer and Decline that rings until answered. Silent mode and do not disturb are respected either way. Nothing here is
 * stored, and the wake that led to the ring carries nothing about a call.
 */
final class CallRinger {
  static final String ANSWER = "org.lonunjie.om.CALL_ANSWER";
  static final String DECLINE = "org.lonunjie.om.CALL_DECLINE";
  private static final String EXTRA_CALL = "call";
  private static final String CHANNEL = "incoming_calls";
  private static final int RINGING = 3;
  private static final int MISSED = 4;
  /** Longer than Core's ring window, for a page that is too throttled to say stop. */
  private static final long LIMIT_MS = 50_000;
  private static final long[] PATTERN = {0, 900, 900};

  // All state is touched on the main thread only.
  private static final Handler MAIN = new Handler(Looper.getMainLooper());
  private static final Runnable TIMEOUT = CallRinger::quiet;
  private static HostBridge page;
  private static WakeService service;
  private static Context app;
  private static JSONObject call;
  private static JSONObject action;
  private static Ringtone tone;
  private static boolean asService;

  private CallRinger() {}

  static void add(Activity activity, HostBridge bridge) {
    page = bridge;
    app = activity.getApplicationContext();
    bridge.add("call.ring", (args, reply) -> {
      call = args;
      MAIN.removeCallbacks(TIMEOUT);
      MAIN.postDelayed(TIMEOUT, LIMIT_MS);
      WakeService.clearArrived(app);
      present();
      reply.ok();
    });
    bridge.add("call.ringStop", (args, reply) -> {
      quiet();
      JSONObject missed = args.optJSONObject("missed");
      if (missed != null && !MainActivity.visible) missed(missed);
      reply.ok();
    });
    bridge.add("call.action", (args, reply) -> {
      JSONObject taken = action;
      action = null;
      reply.ok(taken == null ? new JSONObject() : taken);
    });
  }

  static void closed(HostBridge bridge) {
    if (page != bridge) return;
    page = null;
    action = null;
    quiet();
  }

  /** The wake service, while it runs: the call notification can then use the system's call style. */
  static void serving(WakeService running) {
    service = running;
    if (running == null) asService = false;
    else if (asService) present();
  }

  /** A Home said something new is stored while OM is off screen: a page that is still alive collects now. */
  static void wake(Context context) {
    MAIN.post(() -> {
      if (page == null) return;
      // The phone may sleep again at once; the page needs a moment to fetch and decrypt.
      context.getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "om:wake").acquire(15_000L);
      page.event("wake");
    });
  }

  /** Answer or Decline from the notification. Only the call that is ringing is acted on, whoever sent the intent. */
  static boolean receive(Intent intent) {
    String name = intent == null ? null : intent.getAction();
    if (!ANSWER.equals(name) && !DECLINE.equals(name)) return false;
    String id = intent.getStringExtra(EXTRA_CALL);
    if (page == null || call == null || id == null || !id.equals(call.optString("id"))) return true;
    try {
      action = new JSONObject().put("action", ANSWER.equals(name) ? "answer" : "decline").put("id", id);
    } catch (JSONException e) {
      return true;
    }
    quiet();
    page.event("call");
    return true;
  }

  /** OM came to the screen or left it while ringing: change how it rings. */
  static void moved() {
    if (call != null) present();
  }

  private static void present() {
    if (MainActivity.visible) {
      dismiss();
      sound();
    } else {
      silence();
      post();
    }
  }

  private static void quiet() {
    call = null;
    MAIN.removeCallbacks(TIMEOUT);
    silence();
    dismiss();
  }

  private static void sound() {
    if (tone != null) return;
    AudioManager audio = app.getSystemService(AudioManager.class);
    NotificationManager manager = app.getSystemService(NotificationManager.class);
    if (manager.getCurrentInterruptionFilter() > NotificationManager.INTERRUPTION_FILTER_ALL) return;
    int mode = audio.getRingerMode();
    if (mode == AudioManager.RINGER_MODE_SILENT) return;
    Vibrator vibrator = app.getSystemService(Vibrator.class);
    if (vibrator != null) vibrator.vibrate(VibrationEffect.createWaveform(PATTERN, 0), ringtoneAttributes());
    if (mode != AudioManager.RINGER_MODE_NORMAL) return;
    Uri uri = RingtoneManager.getActualDefaultRingtoneUri(app, RingtoneManager.TYPE_RINGTONE);
    tone = uri == null ? null : RingtoneManager.getRingtone(app, uri);
    if (tone == null) return;
    tone.setAudioAttributes(ringtoneAttributes());
    if (Build.VERSION.SDK_INT >= 28) tone.setLooping(true);
    tone.play();
  }

  private static void silence() {
    if (tone != null) tone.stop();
    tone = null;
    Vibrator vibrator = app == null ? null : app.getSystemService(Vibrator.class);
    if (vibrator != null) vibrator.cancel();
  }

  private static AudioAttributes ringtoneAttributes() {
    return new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
  }

  static void createChannel(Context context) {
    NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH);
    channel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), ringtoneAttributes());
    channel.enableVibration(true);
    channel.setVibrationPattern(PATTERN);
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    manager.createNotificationChannel(channel);
    // The channel of earlier builds, which rang like a message and was never used.
    manager.deleteNotificationChannel("calls");
  }

  private static PendingIntent act(String name, String id) {
    int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
    // Answering opens OM, which may have to ask for the microphone; declining does not.
    if (ANSWER.equals(name)) {
      return PendingIntent.getActivity(app, 2, new Intent(app, MainActivity.class).setAction(name).putExtra(EXTRA_CALL, id), flags);
    }
    return PendingIntent.getService(app, 3, new Intent(app, WakeService.class).setAction(name).putExtra(EXTRA_CALL, id), flags);
  }

  private static Notification.Builder builder(String channel) {
    PendingIntent open = PendingIntent.getActivity(app, 0, new Intent(app, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    return new Notification.Builder(app, channel).setSmallIcon(R.drawable.ic_notice).setContentIntent(open);
  }

  /** The caller's name is on the notification only; a locked screen that hides private content shows the kind of call. */
  private static Notification.Builder incoming() {
    String name = call.optString("name");
    return builder(CHANNEL)
        .setContentTitle(name)
        .setContentText(call.optString("text"))
        .setCategory(Notification.CATEGORY_CALL)
        .setOngoing(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setPublicVersion(builder(CHANNEL).setContentTitle(call.optString("text")).build());
  }

  private static Notification insistent(Notification.Builder builder) {
    Notification notification = builder.build();
    notification.flags |= Notification.FLAG_INSISTENT;
    return notification;
  }

  private static void post() {
    createChannel(app);
    NotificationManager manager = app.getSystemService(NotificationManager.class);
    String id = call.optString("id");
    PendingIntent answer = act(ANSWER, id);
    PendingIntent decline = act(DECLINE, id);
    // The system's call style is allowed only for a foreground service's notification.
    if (Build.VERSION.SDK_INT >= 31 && service != null) {
      try {
        Person caller = new Person.Builder().setName(call.optString("name")).setImportant(true).build();
        Notification ring = insistent(incoming().setStyle(Notification.CallStyle.forIncomingCall(caller, decline, answer)));
        if (Build.VERSION.SDK_INT >= 34) service.startForeground(RINGING, ring, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else service.startForeground(RINGING, ring);
        asService = true;
        return;
      } catch (RuntimeException e) {
        // Refused by this phone: the plain notification below carries the same two actions.
      }
    }
    manager.notify(RINGING, insistent(incoming()
        .addAction(new Notification.Action.Builder(null, call.optString("decline"), decline).build())
        .addAction(new Notification.Action.Builder(null, call.optString("answer"), answer).build())));
  }

  private static void dismiss() {
    if (app == null) return;
    if (asService && service != null) service.restoreForeground();
    asService = false;
    app.getSystemService(NotificationManager.class).cancel(RINGING);
  }

  private static void missed(JSONObject text) {
    WakeService.createChannels(app);
    WakeService.clearArrived(app);
    app.getSystemService(NotificationManager.class).notify(MISSED, builder(WakeService.MESSAGES)
        .setContentTitle(text.optString("title"))
        .setContentText(text.optString("text"))
        .setCategory(Notification.CATEGORY_MISSED_CALL)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setAutoCancel(true)
        .build());
  }

  static void clearMissed(Context context) {
    context.getSystemService(NotificationManager.class).cancel(MISSED);
  }
}
