// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Opens a sign-in page over the app, in the person's own browser (ADR-0364). The session extra is how a Custom Tab is asked
 * for without the browser-helper library; a browser without Custom Tabs ignores it and opens an ordinary tab. The host sees
 * only the address it is given; the sign-in's secret stays in the page's storage.
 */
final class SignInTab {
  private static final String SESSION = "android.support.customtabs.extra.SESSION";

  private SignInTab() {}

  static void add(Activity activity, HostBridge bridge) {
    bridge.add("signIn.open", (args, reply) -> open(activity, args, reply));
  }

  private static void open(Activity activity, JSONObject args, HostBridge.Reply reply) throws JSONException {
    Uri url = Uri.parse(args.getString("url"));
    if (!"https".equals(url.getScheme())) {
      reply.error("failed");
      return;
    }
    Bundle extras = new Bundle();
    extras.putBinder(SESSION, null);
    try {
      activity.startActivity(new Intent(Intent.ACTION_VIEW, url).putExtras(extras));
      reply.ok();
    } catch (ActivityNotFoundException e) {
      reply.error("failed");
    }
  }
}
