package dev.roveplot.pilot

import android.os.Bundle
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import android.widget.*
import androidx.activity.ComponentActivity

class MainActivity : ComponentActivity() {
    private var panel: WebView? = null
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            setPadding(32, 80, 32, 48)
        }
        val address = EditText(this).apply {
            hint = "https://车端域名"
            setSingleLine(true)
        }
        root.addView(TextView(this).apply {
            text = "巡野  /  ROVEPLOT\n连接可信车端"
            textSize = 24f
        })
        root.addView(address)
        root.addView(Button(this).apply {
            text = "打开导航台"
            setOnClickListener {
                val url = android.net.Uri.parse(address.text.toString().trim())
                if (url.scheme != "https" || url.host.isNullOrBlank() || url.userInfo != null) {
                    address.error = "请输入可信 HTTPS 地址"
                    return@setOnClickListener
                }
                val web = WebView(this@MainActivity).apply {
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.javaScriptEnabled = true
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                            request.url.scheme != "https" || request.url.authority != url.authority
                    }
                }
                panel = web
                root.removeAllViews()
                root.addView(web, LinearLayout.LayoutParams(-1, -1))
                web.loadUrl(url.toString())
            }
        })
        setContentView(root)
    }
    override fun onPause() {
        panel?.evaluateJavascript("document.getElementById('halt')?.click()", null)
        panel?.onPause()
        panel?.pauseTimers()
        super.onPause()
    }
    override fun onResume() {
        super.onResume()
        panel?.resumeTimers()
        panel?.onResume()
    }
    override fun onDestroy() {
        panel?.destroy()
        super.onDestroy()
    }
}
