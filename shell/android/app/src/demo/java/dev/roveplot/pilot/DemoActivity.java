package dev.roveplot.pilot;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.*;
import android.widget.FrameLayout;
import java.io.IOException;
import java.util.Collections;

public final class DemoActivity extends Activity {
    private WebView page;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        root.setBackgroundColor(0xff0a100d);
        page = new WebView(this);
        page.setBackgroundColor(0xff0a100d);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setBlockNetworkLoads(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                android.net.Uri uri = request.getUrl();
                String p = uri.getPath();
                if ("appassets.androidplatform.net".equals(uri.getHost()) && p != null &&
                    p.matches("/(mobile|shared)/[a-zA-Z0-9_./-]+") && !p.contains("..")) {
                    String mime = p.endsWith(".js") ? "application/javascript" :
                        p.endsWith(".css") ? "text/css" : p.endsWith(".ttf") ? "font/ttf" : "text/html";
                    try {
                        return new WebResourceResponse(mime, p.endsWith(".ttf") ? null : "UTF-8",
                            getAssets().open(p.substring(1)));
                    } catch (IOException ignored) {}
                }
                return new WebResourceResponse("text/plain","UTF-8",404,"Missing",Collections.emptyMap(),null);
            }
        });
        root.addView(page, new FrameLayout.LayoutParams(-1,-1));
        setContentView(root);
        page.loadUrl("https://appassets.androidplatform.net/mobile/index.html");
    }
    @Override protected void onPause() {
        page.onPause();
        page.pauseTimers();
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        page.resumeTimers();
        page.onResume();
    }
    @Override protected void onDestroy() {
        ((FrameLayout)page.getParent()).removeView(page);
        page.destroy();
        super.onDestroy();
    }
}
