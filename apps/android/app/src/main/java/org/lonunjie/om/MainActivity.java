// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import androidx.webkit.ServiceWorkerClientCompat;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.util.Collections;
import java.util.ArrayList;
import java.util.List;

/**
 * OM's Android host (ADR-0355): one WebView showing the packaged web bundle at https://omchat.app. It adds platform
 * capabilities only (files, camera and microphone permission, back, links, and the bridge of ADR-0364); no messaging, crypto or
 * account logic lives here.
 */
public final class MainActivity extends Activity {
  private static final int REQUEST_FILES = 1;
  private static final int REQUEST_MEDIA_PERMISSIONS = 2;
  private static final int REQUEST_SAVE = 3;
  private static final int REQUEST_NOTIFY = 4;
  private static final int REQUEST_LOCATION = 5;
  /** Whether the app is on screen; the wake service stays quiet then. */
  static volatile boolean visible;

  private WebView web;
  private BundleServer server;
  private HostBridge bridge;
  private SaveFiles saves;
  private ShareIn shares;
  private SignInTab signIns;
  private HostAlerts alerts;
  private CallAudio callAudio;
  private ValueCallback<Uri[]> pendingFiles;
  private PermissionRequest pendingPermission;
  private GeolocationPermissions.Callback pendingLocation;
  private String pendingLocationOrigin;

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    server = new BundleServer(getAssets(), BuildConfig.WEB_HOST);
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

    web = new WebView(this);
    FrameLayout root = new FrameLayout(this);
    root.addView(web);
    setContentView(root);
    keepClearOfSystemBars(root);

    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    // For "share where I am" only: one fix, after the person asks in the app and Android's own prompt.
    s.setGeolocationEnabled(true);
    s.setSupportMultipleWindows(false);
    s.setJavaScriptCanOpenWindowsAutomatically(false);
    // A call's remote audio starts without a tap on the media element, as it does in the installed PWA.
    s.setMediaPlaybackRequiresUserGesture(false);

    // The service worker's own requests (bundle manifest, update checks) are served from the package too.
    if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)
        && WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
      ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat() {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
          return server.handle(request);
        }
      });
    }

    bridge = new HostBridge(this);
    saves = new SaveFiles(this, bridge, REQUEST_SAVE);
    ShareOut.add(this, bridge);
    shares = new ShareIn(this, bridge);
    signIns = SignInTab.add(this, bridge);
    alerts = new HostAlerts(this, bridge, REQUEST_NOTIFY);
    CallRinger.add(this, bridge);
    callAudio = CallAudio.add(this, bridge);
    bridge.attach(web, BuildConfig.WEB_HOST);
    skipHomeScreenStep();

    web.setWebViewClient(new HostClient());
    web.setWebChromeClient(new HostChrome());

    if (Build.VERSION.SDK_INT >= 33) {
      getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
    }

    if (savedInstanceState != null) {
      web.restoreState(savedInstanceState);
    } else {
      web.loadUrl(startAddress(getIntent()));
      // A share that started the app; not one replayed from the recent apps list. The page asks for it once it is up.
      if ((getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) shares.receive(getIntent());
    }
  }

  /**
   * This app is already installed, so the web app's "add OM to your Home Screen" first-run step (ADR-UIUX-0022, meant for a
   * browser tab) does not apply. Web releases up to 0.4.1 cannot tell, so the step is marked as passed before their scripts run,
   * in the same stored preference that its "Not now" button writes. No byte of the packaged release changes.
   */
  private void skipHomeScreenStep() {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
    WebViewCompat.addDocumentStartJavaScript(web,
        "try { localStorage.setItem('om-home-screen-first-skipped-v1', '1'); } catch (e) {}",
        Collections.singleton("https://" + BuildConfig.WEB_HOST));
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    if (CallRinger.receive(intent)) return;
    if (shares.receive(intent)) return;
    Uri data = intent.getData();
    // An invite or chat link opened while OM is running (an App Link to omchat.app), or a sign-in coming back.
    if (data != null && isOwnOrigin(data) && !signIns.receive(data.toString())) web.loadUrl(data.toString());
  }

  @Override
  protected void onSaveInstanceState(Bundle outState) {
    super.onSaveInstanceState(outState);
    web.saveState(outState);
  }

  @Override
  protected void onStart() {
    super.onStart();
    visible = true;
    WakeService.clearArrived(this);
    CallRinger.clearMissed(this);
    CallRinger.moved();
  }

  @Override
  protected void onStop() {
    visible = false;
    CallRinger.moved();
    super.onStop();
  }

  @Override
  protected void onDestroy() {
    CallRinger.closed(bridge);
    if (callAudio != null) callAudio.release();
    if (saves != null) saves.close();
    if (shares != null) shares.close();
    if (web != null) web.destroy();
    super.onDestroy();
  }

  @SuppressWarnings("deprecation")
  @Override
  public void onBackPressed() {
    goBack();
  }

  private void goBack() {
    if (web.canGoBack()) {
      web.goBack();
    } else {
      finish();
    }
  }

  private String startAddress(Intent intent) {
    Uri data = intent == null ? null : intent.getData();
    if (data != null && isOwnOrigin(data)) return data.toString();
    return "https://" + BuildConfig.WEB_HOST + "/";
  }

  private static boolean isOwnOrigin(Uri uri) {
    return "https".equals(uri.getScheme()) && BuildConfig.WEB_HOST.equalsIgnoreCase(uri.getHost());
  }

  /**
   * Android 15+ draws apps edge to edge. The frame around the WebView is padded so OM never sits under the status bar, the
   * navigation bar, a camera cutout or the keyboard. A WebView ignores padding of its own, so it has to be the parent; the
   * insets are used up here, so the page does not make room for them a second time.
   */
  @SuppressWarnings("deprecation")
  private void keepClearOfSystemBars(View root) {
    root.setOnApplyWindowInsetsListener((v, insets) -> {
      if (Build.VERSION.SDK_INT >= 30) {
        Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
        v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
        return WindowInsets.CONSUMED;
      }
      v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
          insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
      return insets.consumeSystemWindowInsets();
    });
  }

  private final class HostClient extends WebViewClient {
    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
      return server.handle(request);
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
      Uri url = request.getUrl();
      if (isOwnOrigin(url)) return false;
      // Any other page opens in the person's browser, never inside OM's window (a link someone sent, a sign-in page).
      try {
        startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
      } catch (ActivityNotFoundException e) {
        // No app can open it; stay where we are.
      }
      return true;
    }
  }

  private final class HostChrome extends WebChromeClient {
    @Override
    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
      if (pendingFiles != null) pendingFiles.onReceiveValue(null);
      pendingFiles = callback;
      try {
        startActivityForResult(params.createIntent(), REQUEST_FILES);
        return true;
      } catch (ActivityNotFoundException e) {
        pendingFiles = null;
        return false;
      }
    }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
      // Only OM's own page may ask, and only for the camera and the microphone (calls, scanning an invite code).
      if (!isOwnOrigin(request.getOrigin())) {
        request.deny();
        return;
      }
      List<String> missing = new ArrayList<>();
      for (String resource : request.getResources()) {
        String permission = androidPermission(resource);
        if (permission != null && checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
      }
      if (missing.isEmpty()) {
        grantAllowed(request);
        return;
      }
      if (pendingPermission != null) pendingPermission.deny();
      pendingPermission = request;
      requestPermissions(missing.toArray(new String[0]), REQUEST_MEDIA_PERMISSIONS);
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
      if (pendingPermission == request) pendingPermission = null;
    }

    @Override
    public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
      // Only OM's own page may ask. Nothing is remembered by the WebView: Android's permission is the only record.
      if (!isOwnOrigin(Uri.parse(origin))) {
        callback.invoke(origin, false, false);
        return;
      }
      if (locationAllowed()) {
        callback.invoke(origin, true, false);
        return;
      }
      if (pendingLocation != null) pendingLocation.invoke(pendingLocationOrigin, false, false);
      pendingLocation = callback;
      pendingLocationOrigin = origin;
      // Both together, so Android lets the person choose precise or approximate.
      requestPermissions(new String[] {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQUEST_LOCATION);
    }

    @Override
    public void onGeolocationPermissionsHidePrompt() {
      pendingLocation = null;
    }
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
    super.onRequestPermissionsResult(requestCode, permissions, results);
    if (requestCode == REQUEST_NOTIFY) {
      alerts.onPermissionResult(results);
      return;
    }
    if (requestCode == REQUEST_LOCATION) {
      if (pendingLocation != null) pendingLocation.invoke(pendingLocationOrigin, locationAllowed(), false);
      pendingLocation = null;
      return;
    }
    if (requestCode != REQUEST_MEDIA_PERMISSIONS || pendingPermission == null) return;
    PermissionRequest request = pendingPermission;
    pendingPermission = null;
    grantAllowed(request);
  }

  private boolean locationAllowed() {
    return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
  }

  /** Grants the web page the resources whose Android permission the person allowed; denies when none were. */
  private void grantAllowed(PermissionRequest request) {
    List<String> granted = new ArrayList<>();
    for (String resource : request.getResources()) {
      String permission = androidPermission(resource);
      if (permission != null && checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) granted.add(resource);
    }
    if (granted.isEmpty()) {
      request.deny();
    } else {
      request.grant(granted.toArray(new String[0]));
    }
  }

  private static String androidPermission(String resource) {
    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
    return null;
  }

  @SuppressWarnings("deprecation")
  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    super.onActivityResult(requestCode, resultCode, data);
    if (requestCode == REQUEST_SAVE) {
      saves.onResult(resultCode, data);
      return;
    }
    if (requestCode != REQUEST_FILES || pendingFiles == null) return;
    pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
    pendingFiles = null;
  }
}
