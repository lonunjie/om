// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.net.Uri;
import android.webkit.WebView;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The one channel between OM's page and the host (ADR-0364): {@code window.omHost}, a web message listener that WebView
 * injects only into pages of OM's own origin, and that is answered only for the main frame. It carries platform requests;
 * no messaging, crypto or account logic passes through or lives behind it. Where the installed WebView lacks the feature
 * the object is absent and the page behaves as in a browser.
 */
final class HostBridge {
  static final int PROTOCOL = 1;
  private static final String NAME = "omHost";

  /** One request; call exactly one of the reply's methods, on any thread, now or later. */
  interface Op {
    void run(JSONObject args, Reply reply) throws JSONException;
  }

  final class Reply {
    private final int id;
    private final JavaScriptReplyProxy to;

    private Reply(int id, JavaScriptReplyProxy to) {
      this.id = id;
      this.to = to;
    }

    void ok() {
      ok(new JSONObject());
    }

    void ok(JSONObject result) {
      send(to, message().put("id", id).put("ok", true).put("result", result));
    }

    void error(String code) {
      send(to, message().put("id", id).put("ok", false).put("error", code));
    }
  }

  private final Activity activity;
  private final Map<String, Op> ops = new HashMap<>();
  private JavaScriptReplyProxy page;
  private final List<Runnable> onHello = new ArrayList<>();

  HostBridge(Activity activity) {
    this.activity = activity;
    ops.put("hello", (args, reply) -> {
      for (Runnable r : onHello) r.run();
      reply.ok();
    });
  }

  void add(String op, Op handler) {
    ops.put(op, handler);
  }

  /** Runs when a page starts, before it gets its answer. */
  void onHello(Runnable r) {
    onHello.add(r);
  }

  /** Injects the object. Must run before the page loads. */
  void attach(WebView web, String host) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
    WebViewCompat.addWebMessageListener(web, NAME, Collections.singleton("https://" + host),
        (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
          if (!isMainFrame || !ownOrigin(sourceOrigin, host)) return;
          receive(message, replyProxy);
        });
  }

  /** Tells the page something is waiting for it. Lost if no page has said hello yet; the page asks when it starts. */
  void event(String name) {
    if (page != null) send(page, message().put("event", name));
  }

  private static boolean ownOrigin(Uri origin, String host) {
    return "https".equals(origin.getScheme()) && host.equalsIgnoreCase(origin.getHost());
  }

  private void receive(WebMessageCompat message, JavaScriptReplyProxy from) {
    Reply reply = null;
    try {
      String data = message.getData();
      if (data == null) return;
      JSONObject request = new JSONObject(data);
      if (request.optInt("v") != PROTOCOL) return;
      reply = new Reply(request.getInt("id"), from);
      page = from;
      Op op = ops.get(request.optString("op"));
      if (op == null) {
        reply.error("unknown_op");
        return;
      }
      JSONObject args = request.optJSONObject("args");
      op.run(args == null ? new JSONObject() : args, reply);
    } catch (JSONException e) {
      if (reply != null) reply.error("invalid_request");
    } catch (RuntimeException e) {
      if (reply != null) reply.error("failed");
    }
  }

  private static Message message() {
    return new Message().put("v", PROTOCOL);
  }

  /** A JSONObject whose puts cannot throw for the plain values used here. */
  private static final class Message {
    private final JSONObject json = new JSONObject();

    Message put(String key, Object value) {
      try {
        json.put(key, value);
      } catch (JSONException e) {
        throw new IllegalStateException(e);
      }
      return this;
    }
  }

  private void send(JavaScriptReplyProxy to, Message message) {
    activity.runOnUiThread(() -> {
      if (!activity.isDestroyed()) to.postMessage(message.json.toString());
    });
  }
}
