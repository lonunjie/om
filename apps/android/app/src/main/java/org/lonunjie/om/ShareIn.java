// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What another app shared to OM (ADR-0364): held here until the page takes it. The host only hands it over; the person picks
 * the chat and sends, so sharing alone sends nothing. Only {@code content:} files are read: a {@code file:} path could name
 * the app's own private files.
 */
final class ShareIn {
  private static final int MAX_FILES = 8;
  private static final long MAX_FILE_BYTES = 64L * 1024 * 1024;
  private static final int PIECE_BYTES = 192 * 1024;

  private final Activity activity;
  private final HostBridge bridge;
  private final ExecutorService reader = Executors.newSingleThreadExecutor();
  private Intent pending; // UI thread
  private List<Uri> files = new ArrayList<>(); // UI thread
  // Reader thread.
  private InputStream stream;
  private Uri streaming;
  private long streamed;

  ShareIn(Activity activity, HostBridge bridge) {
    this.activity = activity;
    this.bridge = bridge;
    bridge.add("share.take", this::take);
    bridge.add("share.read", this::read);
    bridge.add("share.done", (args, reply) -> {
      forget();
      reply.ok();
    });
  }

  /** Keeps a share intent for the page; false for any other intent. */
  boolean receive(Intent intent) {
    if (intent == null) return false;
    String action = intent.getAction();
    if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return false;
    forget();
    pending = intent;
    bridge.event("share");
    return true;
  }

  private void forget() {
    pending = null;
    files = new ArrayList<>();
    reader.execute(this::closeStream);
  }

  @SuppressWarnings("deprecation")
  private static List<Uri> streams(Intent intent) {
    List<Uri> out = new ArrayList<>();
    if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
      ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
      if (many != null) out.addAll(many);
    } else {
      Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
      if (one != null) out.add(one);
    }
    return out;
  }

  private void take(JSONObject args, HostBridge.Reply reply) throws JSONException {
    Intent intent = pending;
    if (intent == null) {
      reply.ok(new JSONObject().put("pending", false));
      return;
    }
    CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
    JSONObject out = new JSONObject()
        .put("pending", true)
        .put("title", title == null ? "" : title)
        .put("text", text == null ? "" : text.toString());
    List<Uri> offered = streams(intent);
    String fallback = intent.getType();
    reader.execute(() -> {
      List<Uri> kept = new ArrayList<>();
      JSONArray list = new JSONArray();
      int skipped = 0;
      try {
        for (Uri uri : offered) {
          JSONObject file = uri == null ? null : describe(uri, fallback);
          if (file == null || kept.size() >= MAX_FILES) {
            skipped++;
            continue;
          }
          kept.add(uri);
          list.put(file);
        }
        out.put("files", list).put("skipped", skipped);
      } catch (JSONException e) {
        reply.error("failed");
        return;
      }
      activity.runOnUiThread(() -> {
        files = kept;
        reply.ok(out);
      });
    });
  }

  /** Reader thread. Null for a file that is not offered through a content provider, or is too big. */
  private JSONObject describe(Uri uri, String fallbackType) throws JSONException {
    if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return null;
    ContentResolver resolver = activity.getContentResolver();
    String name = "file";
    try (Cursor c = resolver.query(uri, new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
      if (c != null && c.moveToFirst()) {
        if (!c.isNull(0)) name = c.getString(0);
        if (!c.isNull(1) && c.getLong(1) > MAX_FILE_BYTES) return null;
      }
      String type = resolver.getType(uri);
      if (type == null) type = fallbackType == null || fallbackType.contains("*") ? "application/octet-stream" : fallbackType;
      return new JSONObject().put("name", name).put("type", type);
    } catch (RuntimeException e) {
      return null;
    }
  }

  /** The next piece of one file; files are read one after another. */
  private void read(JSONObject args, HostBridge.Reply reply) throws JSONException {
    int index = args.getInt("index");
    if (index < 0 || index >= files.size()) {
      reply.error("failed");
      return;
    }
    Uri uri = files.get(index);
    reader.execute(() -> {
      try {
        if (!uri.equals(streaming)) {
          closeStream();
          stream = activity.getContentResolver().openInputStream(uri);
          if (stream == null) throw new IOException("no stream");
          streaming = uri;
        }
        byte[] piece = new byte[PIECE_BYTES];
        int length = 0;
        boolean done = false;
        while (length < piece.length && !done) {
          int n = stream.read(piece, length, piece.length - length);
          if (n < 0) done = true;
          else length += n;
        }
        streamed += length;
        // A provider may not have said the size.
        if (streamed > MAX_FILE_BYTES) throw new IOException("too big");
        if (done) closeStream();
        reply.ok(new JSONObject().put("data", Base64.encodeToString(piece, 0, length, Base64.NO_WRAP)).put("done", done));
      } catch (IOException | JSONException | RuntimeException e) {
        closeStream();
        reply.error("failed");
      }
    });
  }

  private void closeStream() {
    InputStream open = stream;
    stream = null;
    streaming = null;
    streamed = 0;
    if (open == null) return;
    try {
      open.close();
    } catch (IOException ignored) {
      // Nothing was being written.
    }
  }

  void close() {
    reader.execute(this::closeStream);
    reader.shutdown();
  }
}
