// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * The bridge side of alerts (ADR-0364). The page decides; the notification permission is asked for only when it says so,
 * which is from the person's own tap on "Turn on notifications", never at launch.
 */
final class HostAlerts {
  private static final String ASKED = "notificationsAsked";

  private final Activity activity;
  private final int requestCode;
  private HostBridge.Reply asking;

  HostAlerts(Activity activity, HostBridge bridge, int requestCode) {
    this.activity = activity;
    this.requestCode = requestCode;
    bridge.add("alerts.permission", this::permission);
    bridge.add("alerts.start", this::start);
    bridge.add("alerts.stop", (args, reply) -> {
      activity.stopService(new Intent(activity, WakeService.class));
      WakeService.clearArrived(activity);
      reply.ok();
    });
  }

  private boolean granted() {
    return activity.getSystemService(NotificationManager.class).areNotificationsEnabled();
  }

  private void answer(HostBridge.Reply reply) {
    boolean asked = activity.getPreferences(Activity.MODE_PRIVATE).getBoolean(ASKED, false);
    String state = granted() ? "granted" : asked ? "denied" : "default";
    try {
      reply.ok(new JSONObject().put("permission", state));
    } catch (JSONException e) {
      reply.error("failed");
    }
  }

  private void permission(JSONObject args, HostBridge.Reply reply) {
    if (!args.optBoolean("ask") || granted() || Build.VERSION.SDK_INT < 33 || asking != null) {
      answer(reply);
      return;
    }
    asking = reply;
    activity.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, requestCode);
  }

  void onPermissionResult(int[] results) {
    HostBridge.Reply reply = asking;
    asking = null;
    if (results.length > 0 && results[0] != PackageManager.PERMISSION_GRANTED) {
      activity.getPreferences(Activity.MODE_PRIVATE).edit().putBoolean(ASKED, true).apply();
    }
    if (reply != null) answer(reply);
  }

  private void start(JSONObject args, HostBridge.Reply reply) {
    try {
      activity.startForegroundService(WakeService.configure(activity, args));
      reply.ok();
    } catch (IllegalStateException | SecurityException e) {
      // The system refuses to start it from the background.
      reply.error("failed");
    }
  }
}
