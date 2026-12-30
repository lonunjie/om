// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.os.Handler;
import android.os.Looper;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The channel pages {@link WakeService} looks at. A page has changed when the digest of its bytes is not the one last seen.
 * Only https, no redirects, a bounded read; nothing is stored beyond the digests, and those only in memory.
 */
final class ChannelPages {
  private static final int MAX_PAGES = 48;
  private static final int MAX_BYTES = 2 * 1024 * 1024;
  private static final int TIMEOUT_MILLIS = 8000;

  /** The digest last seen, by address and by what the page said it had then, so that giving the list again repeats no notice. */
  private static final Map<String, String> SEEN = new ConcurrentHashMap<>();

  private static final class Page {
    final String url;
    final String known;

    Page(String url, String known) {
      this.url = url;
      this.known = known;
    }
  }

  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final Handler main = new Handler(Looper.getMainLooper());
  private final Runnable changed;
  private volatile List<Page> pages = new ArrayList<>();

  ChannelPages(Runnable changed) {
    this.changed = changed;
  }

  /** Replaces the list. {@code json} is an array of {url, etag?, next?}. */
  void watch(String json) {
    List<Page> list = new ArrayList<>();
    try {
      JSONArray array = new JSONArray(json);
      for (int i = 0; i < array.length() && i < MAX_PAGES; i++) {
        JSONObject one = array.getJSONObject(i);
        list.add(new Page(one.getString("url"), one.optString("etag")));
        String next = one.optString("next");
        // The page after a full one is not there yet, so finding it at all is news.
        if (!next.isEmpty()) list.add(new Page(next, ""));
      }
    } catch (JSONException e) {
      list.clear();
    }
    pages = list;
  }

  boolean isEmpty() {
    return pages.isEmpty();
  }

  /** Reads every page once, off the main thread. {@code done} runs when it is over. */
  void check(Runnable done) {
    List<Page> list = pages;
    if (worker.isShutdown()) return;
    worker.execute(() -> {
      boolean news = false;
      for (Page page : list) {
        String key = page.url + ' ' + page.known;
        String before = SEEN.containsKey(key) ? SEEN.get(key) : page.known;
        String now = digest(page.url, before);
        if (now != null && !now.equals(before)) {
          SEEN.put(key, now);
          news = true;
        }
      }
      if (news) main.post(changed);
      done.run();
    });
  }

  void close() {
    worker.shutdownNow();
  }

  /** The digest of the page as it is now; {@code known} when the service says it is unchanged; null when it could not be read. */
  private static String digest(String address, String known) {
    HttpURLConnection connection = null;
    try {
      URL url = new URL(address);
      if (!"https".equals(url.getProtocol())) return null;
      connection = (HttpURLConnection) url.openConnection();
      connection.setInstanceFollowRedirects(false);
      connection.setConnectTimeout(TIMEOUT_MILLIS);
      connection.setReadTimeout(TIMEOUT_MILLIS);
      connection.setUseCaches(false);
      if (!known.isEmpty()) connection.setRequestProperty("If-None-Match", "\"" + known + "\"");
      int status = connection.getResponseCode();
      if (status == HttpURLConnection.HTTP_NOT_MODIFIED) return known;
      if (status != HttpURLConnection.HTTP_OK) return null;
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      byte[] chunk = new byte[8192];
      int total = 0;
      try (InputStream in = connection.getInputStream()) {
        for (int n = in.read(chunk); n != -1; n = in.read(chunk)) {
          total += n;
          if (total > MAX_BYTES) return null;
          sha.update(chunk, 0, n);
        }
      }
      return Base64.encodeToString(sha.digest(), Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    } catch (IOException | NoSuchAlgorithmException | RuntimeException e) {
      return null;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }
}
