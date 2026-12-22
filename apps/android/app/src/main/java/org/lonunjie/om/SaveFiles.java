// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * "Save file" through the system file saver (ADR-0364): the person picks the place, the page then streams the bytes in
 * pieces. One save at a time. A save that does not finish is deleted, so no half-written file is left looking whole.
 * The fields below belong to the UI thread; only the stream is touched on the writer thread.
 */
final class SaveFiles {
  private final Activity activity;
  private final int requestCode;
  private final ExecutorService writer = Executors.newSingleThreadExecutor();
  private HostBridge.Reply choosing;
  private Target target;

  private static final class Target {
    final Uri uri;
    OutputStream out;
    boolean broken;

    Target(Uri uri) {
      this.uri = uri;
    }
  }

  SaveFiles(Activity activity, HostBridge bridge, int requestCode) {
    this.activity = activity;
    this.requestCode = requestCode;
    bridge.add("save.begin", this::begin);
    bridge.add("save.chunk", this::chunk);
    bridge.add("save.end", this::end);
    bridge.add("save.abort", (args, reply) -> {
      discard();
      reply.ok();
    });
    // A page that has just started knows nothing of a save the previous one began.
    bridge.onHello(() -> {
      choosing = null;
      discard();
    });
  }

  private void begin(JSONObject args, HostBridge.Reply reply) throws JSONException {
    if (choosing != null || target != null) {
      reply.error("busy");
      return;
    }
    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE)
        .setType(args.optString("mime", "application/octet-stream"))
        .putExtra(Intent.EXTRA_TITLE, args.getString("name"));
    try {
      activity.startActivityForResult(intent, requestCode);
      choosing = reply;
    } catch (ActivityNotFoundException e) {
      reply.error("failed");
    }
  }

  void onResult(int resultCode, Intent data) {
    HostBridge.Reply reply = choosing;
    choosing = null;
    Uri uri = resultCode == Activity.RESULT_OK && data != null ? data.getData() : null;
    if (reply == null) {
      // Nobody is left to write it (the page or the activity restarted meanwhile).
      if (uri != null) writer.execute(() -> delete(uri));
      return;
    }
    if (uri == null) {
      reply.error("cancelled");
      return;
    }
    Target opened = new Target(uri);
    target = opened;
    writer.execute(() -> {
      try {
        opened.out = activity.getContentResolver().openOutputStream(uri, "wt");
        if (opened.out == null) throw new IOException("no stream");
        reply.ok();
      } catch (IOException | RuntimeException e) {
        fail(opened, reply);
      }
    });
  }

  private void chunk(JSONObject args, HostBridge.Reply reply) throws JSONException {
    Target current = target;
    byte[] bytes = Base64.decode(args.getString("data"), Base64.DEFAULT);
    if (current == null) {
      reply.error("failed");
      return;
    }
    writer.execute(() -> {
      try {
        if (current.broken || current.out == null) throw new IOException("closed");
        current.out.write(bytes);
        reply.ok();
      } catch (IOException | RuntimeException e) {
        fail(current, reply);
      }
    });
  }

  private void end(JSONObject args, HostBridge.Reply reply) {
    Target current = target;
    target = null;
    if (current == null) {
      reply.error("failed");
      return;
    }
    writer.execute(() -> {
      try {
        if (current.broken || current.out == null) throw new IOException("closed");
        current.out.close();
        reply.ok();
      } catch (IOException | RuntimeException e) {
        fail(current, reply);
      }
    });
  }

  /** Writer thread. */
  private void fail(Target failed, HostBridge.Reply reply) {
    remove(failed);
    activity.runOnUiThread(() -> {
      if (target == failed) target = null;
    });
    reply.error("failed");
  }

  private void discard() {
    Target current = target;
    target = null;
    if (current != null) writer.execute(() -> remove(current));
  }

  /** Writer thread. */
  private void remove(Target gone) {
    if (gone.broken) return;
    gone.broken = true;
    try {
      if (gone.out != null) gone.out.close();
    } catch (IOException ignored) {
      // The document is deleted next either way.
    }
    delete(gone.uri);
  }

  private void delete(Uri uri) {
    try {
      DocumentsContract.deleteDocument(activity.getContentResolver(), uri);
    } catch (IOException | RuntimeException ignored) {
      // Some providers do not allow deleting; an empty or short file is then left for the person to remove.
    }
  }

  void close() {
    discard();
    writer.shutdown();
  }
}
