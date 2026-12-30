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
 * <p>A Google Drive sign-in (ADR-0428) comes back with its answer in the address and a page that is waiting for it, so that
 * address is handed to the page and not loaded: a reload would lose what the page was doing.
 */
final class SignInTab {
  private static final String SESSION = "android.support.customtabs.extra.SESSION";
  private static final String TAB_SERVICE = "android.support.customtabs.action.CustomTabsService";
  private static final String CHROME = "com.android.chrome";
  /** The mark the page puts in the `state` of a Drive sign-in begun in this app. */
  private static final Pattern DRIVE_STATE = Pattern.compile("[?#&]state=app(~|%7[Ee])drive(~|%7[Ee])");

  private final HostBridge bridge;
  private String returned;

  private SignInTab(HostBridge bridge) {
    this.bridge = bridge;
  }

  static SignInTab add(Activity activity, HostBridge bridge) {
    SignInTab tab = new SignInTab(bridge);
    bridge.add("signIn.open", (args, reply) -> open(activity, args, reply));
    bridge.add("signIn.take", tab::take);
    return tab;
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

  private static void open(Activity activity, JSONObject args, HostBridge.Reply reply) throws JSONException {
    Uri url = Uri.parse(args.getString("url"));
    if (!"https".equals(url.getScheme())) {
      reply.error("failed");
      return;
    }
    Bundle extras = new Bundle();
    extras.putBinder(SESSION, null);
    Intent view = new Intent(Intent.ACTION_VIEW, url).putExtras(extras).setPackage(tabBrowser(activity.getPackageManager()));
    try {
      activity.startActivity(view);
      reply.ok();
    } catch (ActivityNotFoundException e) {
      reply.error("failed");
    }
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
