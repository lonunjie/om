// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;

/**
 * The page's "Share" through Android's share sheet (ADR-0364, ADR-UIUX-0028): a WebView has no share of its own. Only the words
 * and the link the page hands over, and only after the person pressed a button there; nothing goes anywhere until they pick
 * where in the sheet.
 */
final class ShareOut {
  /** Room for a sentence and any OM link. */
  private static final int MAX_CHARS = 8192;

  private ShareOut() {
  }

  static void add(Activity activity, HostBridge bridge) {
    bridge.add("share.send", (args, reply) -> {
      String title = args.optString("title");
      String text = args.optString("text");
      String url = args.optString("url");
      String body = text.isEmpty() ? url : url.isEmpty() ? text : text + " " + url;
      if (body.isEmpty() || body.length() > MAX_CHARS || title.length() > MAX_CHARS) {
        reply.error("invalid_request");
        return;
      }
      Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, body);
      if (!title.isEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TITLE, title);
      // OM itself is left out of its own sheet.
      Intent chooser = Intent.createChooser(send, null)
          .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new ComponentName[] {new ComponentName(activity, MainActivity.class)});
      try {
        activity.startActivity(chooser);
        reply.ok();
      } catch (ActivityNotFoundException e) {
        reply.error("failed");
      }
    });
  }
}
