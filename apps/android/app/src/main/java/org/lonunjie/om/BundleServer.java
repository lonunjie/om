// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Serves the packaged web bundle (assets/www) for https://om.lonunjie.org inside the app (ADR-0178 rule 3, ADR-0355).
 *
 * Every page, script, style and wasm module comes from the package, so the live site can never change the code this app
 * runs. Only the site's server-side parts (NETWORK_PREFIXES) and other origins (a person's own Beacon, Cloudflare's API)
 * go to the network; a missing bundle file under any other path is answered 404, never fetched.
 */
final class BundleServer {
  /** Paths the site serves from its server, not from the bundle: the setup pass-through (ADR-0353) and the signed relay release. */
  private static final String[] NETWORK_PREFIXES = {"/cf-setup/", "/relay-release/"};
  private static final String ROOT = "www";

  private final AssetManager assets;
  private final String host;
  private final Map<String, String> headers;

  BundleServer(AssetManager assets, String host) {
    this.assets = assets;
    this.host = host;
    this.headers = Collections.unmodifiableMap(readHeaders(assets));
  }

  /** The response for a request, or null to let the WebView load it from the network as usual. */
  WebResourceResponse handle(WebResourceRequest request) {
    Uri url = request.getUrl();
    if (!"https".equals(url.getScheme()) || !host.equalsIgnoreCase(url.getHost())) return null;
    String path = url.getPath();
    if (path == null || path.isEmpty()) path = "/";
    for (String prefix : NETWORK_PREFIXES) {
      if (path.startsWith(prefix)) return null;
    }
    if (path.contains("..") || path.contains("\\") || path.equals("/_headers")) return notFound();
    if (path.endsWith("/")) path = path + "index.html";
    InputStream body = open(path);
    if (body == null) {
      // An app address with no file extension (/settings/help) is a page of the single-page app: serve its shell.
      String last = path.substring(path.lastIndexOf('/') + 1);
      if (last.indexOf('.') >= 0) return notFound();
      path = "/index.html";
      body = open(path);
      if (body == null) return notFound();
    }
    String mime = mimeType(path);
    String charset = mime.startsWith("text/") || mime.endsWith("javascript") || mime.endsWith("json") ? "utf-8" : null;
    return new WebResourceResponse(mime, charset, 200, "OK", headers, body);
  }

  private InputStream open(String path) {
    try {
      return assets.open(ROOT + path);
    } catch (IOException e) {
      return null;
    }
  }

  private WebResourceResponse notFound() {
    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers,
        new ByteArrayInputStream(new byte[0]));
  }

  /** The bundle's own security headers (its _headers "/*" block: CSP, nosniff, COOP, Permissions-Policy), sent with every file. */
  private static Map<String, String> readHeaders(AssetManager assets) {
    Map<String, String> out = new HashMap<>();
    try (BufferedReader r = new BufferedReader(new InputStreamReader(assets.open(ROOT + "/_headers"), StandardCharsets.UTF_8))) {
      boolean inAll = false;
      String line;
      while ((line = r.readLine()) != null) {
        if (line.trim().isEmpty() || line.trim().startsWith("#")) continue;
        if (!Character.isWhitespace(line.charAt(0))) {
          inAll = line.trim().equals("/*");
          continue;
        }
        int colon = line.indexOf(':');
        if (inAll && colon > 0) out.put(line.substring(0, colon).trim(), line.substring(colon + 1).trim());
      }
    } catch (IOException e) {
      // A bundle without _headers still runs; the CSP in index.html (if any) applies.
    }
    out.put("Cache-Control", "no-store");
    return out;
  }

  private static String mimeType(String path) {
    String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
    switch (ext) {
      case "html": return "text/html";
      case "js":
      case "mjs": return "text/javascript";
      case "css": return "text/css";
      case "wasm": return "application/wasm";
      case "json": return "application/json";
      case "webmanifest": return "application/manifest+json";
      case "svg": return "image/svg+xml";
      case "png": return "image/png";
      case "jpg":
      case "jpeg": return "image/jpeg";
      case "webp": return "image/webp";
      case "ico": return "image/x-icon";
      case "woff2": return "font/woff2";
      case "txt": return "text/plain";
      default: return "application/octet-stream";
    }
  }
}
