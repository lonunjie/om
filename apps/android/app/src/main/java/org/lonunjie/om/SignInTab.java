// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Opens a sign-in page over the app, in the person's own browser (ADR-0364). The session extra is how a Custom Tab is asked
 * for without the browser-helper library; a browser without Custom Tabs ignores it and leaves the app for an ordinary tab, so
 * Chrome is asked instead where the person's browser has none and Chrome has. The host sees only the address it is given;
 * the sign-in's secret stays in the page's storage.
 *
 * <p>The tab is also asked to be an Auth Tab (ADR-0473): the browser then hands the return straight to the app that opened
 * it, once it has checked through the site's assetlinks.json that the two belong together, so nobody has to press a link to
 * come back. These are the extras of androidx.browser's AuthTabIntent, set without the library. A browser that does not know
 * them shows an ordinary Custom Tab and the return is an App Link as before (ADR-0364).
 *
 * <p>A Google Drive sign-in (ADR-0428) comes back with its answer in the address and a page that is waiting for it, so that
 * address is handed to the page and not loaded: a reload would lose what the page was doing.
 */
final class SignInTab {
  private static final String SESSION = "android.support.customtabs.extra.SESSION";
  private static final String TAB_SERVICE = "android.support.customtabs.action.CustomTabsService";
  private static final String CHROME = "com.android.chrome";
  private static final String AUTH_TAB = "androidx.browser.auth.extra.LAUNCH_AUTH_TAB";
  private static final String AUTH_HOST = "androidx.browser.auth.extra.HTTPS_REDIRECT_HOST";
  private static final String AUTH_PATH = "androidx.browser.auth.extra.HTTPS_REDIRECT_PATH";
  /** AuthTabIntent's RESULT_VERIFICATION_FAILED and RESULT_VERIFICATION_TIMED_OUT. */
  private static final int NOT_VERIFIED = 2;
  private static final int VERIFICATION_TIMED_OUT = 3;
  /** The mark the page puts in the `state` of a Drive sign-in begun in this app. */
  private static final Pattern DRIVE_STATE = Pattern.compile("[?#&]state=app(~|%7[Ee])drive(~|%7[Ee])");

  private final Activity activity;
  private final HostBridge bridge;
  private final int request;
  private String returned;
  /** Set when the browser could not check the site: the next sign-in is an ordinary tab, so it can still finish. */
  private boolean plainTab;

  private SignInTab(Activity activity, HostBridge bridge, int request) {
    this.activity = activity;
    this.bridge = bridge;
    this.request = request;
  }

  static SignInTab add(Activity activity, HostBridge bridge, int request) {
    SignInTab tab = new SignInTab(activity, bridge, request);
    bridge.add("signIn.open", tab::open);
    bridge.add("signIn.take", tab::take);
    return tab;
  }

  /** The Auth Tab's answer: the return address, or null when it was closed, refused or not an Auth Tab at all. */
  Uri result(int resultCode, Intent data) {
    if (resultCode == NOT_VERIFIED || resultCode == VERIFICATION_TIMED_OUT) plainTab = true;
    return resultCode == Activity.RESULT_OK && data != null ? data.getData() : null;
  }

  /** Keeps a returning Drive sign-in for the page; false for any other address of the app's own origin. */
  boolean receive(String url) {
    if (!DRIVE_STATE.matcher(url).find()) return false;
    returned = url;
    bridge.event("signIn.return");
    return true;
  }

  /** The address is given once. */
  private void take(JSONObject args, HostBridge.Reply reply) throws JSONException {
    String url = returned;
    returned = null;
    reply.ok(new JSONObject().put("url", url == null ? "" : url));
  }

  @SuppressWarnings("deprecation")
  private void open(JSONObject args, HostBridge.Reply reply) throws JSONException {
    Uri url = Uri.parse(args.getString("url"));
    if (!"https".equals(url.getScheme())) {
      reply.error("failed");
      return;
    }
    Bundle extras = new Bundle();
    extras.putBinder(SESSION, null);
    Intent view = new Intent(Intent.ACTION_VIEW, url).putExtras(extras).setPackage(tabBrowser(activity.getPackageManager()));
    if (!plainTab) askForReturn(view, url);
    try {
      // For a result, which is how an Auth Tab answers; an ordinary tab only ever answers that it was closed.
      activity.startActivityForResult(view, request);
      reply.ok();
    } catch (ActivityNotFoundException e) {
      reply.error("failed");
    }
  }

  /** Only for a return to the app's own site: that is the one the site's assetlinks.json can vouch for. */
  private static void askForReturn(Intent view, Uri signIn) {
    String back = signIn.getQueryParameter("redirect_uri");
    if (back == null) return;
    Uri to = Uri.parse(back);
    if (!"https".equals(to.getScheme()) || !BuildConfig.WEB_HOST.equalsIgnoreCase(to.getHost())) return;
    String path = to.getPath();
    view.putExtra(AUTH_TAB, true)
        .putExtra(AUTH_HOST, BuildConfig.WEB_HOST)
        .putExtra(AUTH_PATH, path == null || path.isEmpty() ? "/" : path);
  }

  /** The browser to name, or null to leave it to the person's default (which is every case but the one above). */
  private static String tabBrowser(PackageManager packages) {
    List<String> withTabs = new ArrayList<>();
    for (ResolveInfo service : packages.queryIntentServices(new Intent(TAB_SERVICE), 0)) {
      withTabs.add(service.serviceInfo.packageName);
    }
    ResolveInfo usual = packages.resolveActivity(
        new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/")).addCategory(Intent.CATEGORY_BROWSABLE),
        PackageManager.MATCH_DEFAULT_ONLY);
    if (usual != null && withTabs.contains(usual.activityInfo.packageName)) return null;
    return withTabs.contains(CHROME) ? CHROME : null;
  }
}
