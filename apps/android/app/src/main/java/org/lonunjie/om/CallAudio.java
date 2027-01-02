// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.PowerManager;

import org.json.JSONObject;

/**
 * Where a call is heard (ADR-0472): the earpiece or the speaker, which a web page cannot choose on Android. A headset that
 * is connected stays in use unless the speaker is chosen. On the earpiece the screen turns off against the face.
 */
final class CallAudio {
  private final Context context;
  private PowerManager.WakeLock near;
  private boolean held;

  private CallAudio(Context context) {
    this.context = context.getApplicationContext();
  }

  static CallAudio add(Activity activity, HostBridge bridge) {
    CallAudio audio = new CallAudio(activity);
    bridge.add("call.audio", (args, reply) -> {
      if (args.optBoolean("active")) audio.route(args.optBoolean("speaker"));
      else audio.release();
      reply.ok(new JSONObject().put("choice", audio.hasEarpiece()));
    });
    // A page that starts afresh has no call.
    bridge.onHello(audio::release);
    return audio;
  }

  private boolean hasEarpiece() {
    AudioManager audio = context.getSystemService(AudioManager.class);
    if (Build.VERSION.SDK_INT < 31) return context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY);
    for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
      if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) return true;
    }
    return false;
  }

  @SuppressWarnings("deprecation")
  private void route(boolean speaker) {
    AudioManager audio = context.getSystemService(AudioManager.class);
    audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
    held = true;
    if (Build.VERSION.SDK_INT >= 31) {
      AudioDeviceInfo chosen = null;
      boolean headset = false;
      for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
        int type = device.getType();
        if (type == (speaker ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)) chosen = device;
        else if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
            || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET
            || type == AudioDeviceInfo.TYPE_USB_HEADSET) headset = true;
      }
      if (headset && !speaker) audio.clearCommunicationDevice();
      else if (chosen != null) audio.setCommunicationDevice(chosen);
    } else {
      audio.setSpeakerphoneOn(speaker);
    }
    proximity(!speaker);
  }

  private void proximity(boolean on) {
    if (near == null) {
      PowerManager power = context.getSystemService(PowerManager.class);
      if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return;
      near = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "om:call");
      near.setReferenceCounted(false);
    }
    // Four hours: far longer than a call, so that a lost "ended" cannot leave the sensor on for ever.
    if (on) near.acquire(4 * 60 * 60_000L);
    else if (near.isHeld()) near.release();
  }

  @SuppressWarnings("deprecation")
  void release() {
    if (!held) return;
    held = false;
    AudioManager audio = context.getSystemService(AudioManager.class);
    if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice();
    else audio.setSpeakerphoneOn(false);
    audio.setMode(AudioManager.MODE_NORMAL);
    proximity(false);
  }
}
