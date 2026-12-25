package dev.roveplot.pilot

import android.graphics.Color as AndroidColor
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// 夜间测绘仪 / Surveyor 的前六个语义色；与 docs/05、prototype/shared/tokens.css 对齐。
private val Ground = Color(0xFF0A100D)
private val Panel = Color(0xFF111814)
private val Raised = Color(0xFF17211C)
private val Line = Color(0xFF26322B)
private val Ink = Color(0xFFECEAE0)
private val InkDim = Color(0xFFAAB6AD)
private val InkFaint = Color(0xFF7D8B82)
private val Orange = Color(0xFFFF6B3D)
private val OnOrange = Color(0xFF1A0D07)
private val Mint = Color(0xFF98E3BE)
private val Amber = Color(0xFFE7B45C)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT)
        )
        setContent {
            RoveTheme {
                ShellScreen()
            }
        }
    }
}

@Composable
private fun RoveTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Orange,
            onPrimary = OnOrange,
            background = Ground,
            onBackground = Ink,
            surface = Panel,
            onSurface = Ink
        ),
        content = content
    )
}

@Composable
private fun ShellScreen() {
    val tabState = remember { mutableStateOf(0) }
    val checkCount = remember { mutableStateOf(0) }
    val tabs = listOf(
        "现场" to "前视 · 遥控占位",
        "地图" to "点云 · 航线占位",
        "行程" to "回放占位",
        "设备" to "链路 · 设置占位"
    )
    val activeTab = tabs[tabState.value]

    Box(modifier = Modifier.fillMaxSize().background(Ground)) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Header()
            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp)
            ) {
                Spacer(Modifier.height(22.dp))
                Text(
                    text = "三端空壳 · Android",
                    color = Orange,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 0.8.sp
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "看清四周，\n再走下一步。",
                    color = Ink,
                    fontSize = 34.sp,
                    lineHeight = 39.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "这是 Android 空壳的第一版：界面与构建链路已就位，车端、云端和真实控制都还没有接入。",
                    color = InkDim,
                    fontSize = 13.sp,
                    lineHeight = 21.sp
                )
                Spacer(Modifier.height(18.dp))
                StatusPanel()
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = { checkCount.value = checkCount.value + 1 },
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Orange,
                        contentColor = OnOrange
                    )
                ) {
                    Text("检查空壳状态", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
                if (checkCount.value > 0) {
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = "已检查 ${checkCount.value} 次：没有可连接的组件，也没有可用的控制能力。",
                        color = InkDim,
                        fontSize = 12.sp,
                        lineHeight = 19.sp
                    )
                }
                Spacer(Modifier.height(18.dp))
                PlaceholderCard(label = activeTab.first, detail = activeTab.second)
                Spacer(Modifier.height(16.dp))
                Text(
                    text = "没有权限、没有网络、没有地图 SDK、没有 LiveKit / WSS 客户端；生产设计见 docs/02 与 docs/05。",
                    color = InkFaint,
                    fontSize = 11.sp,
                    lineHeight = 18.sp
                )
                Spacer(Modifier.height(22.dp))
            }
            BottomTabs(tabs = tabs, selected = tabState.value, onSelect = { tabState.value = it })
        }
    }
}

@Composable
private fun Header() {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text("△", color = Orange, fontSize = 25.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.width(8.dp))
        Text("巡野", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.width(6.dp))
        Text(
            "ROVEPLOT",
            color = InkFaint,
            fontSize = 10.sp,
            letterSpacing = 1.2.sp,
            modifier = Modifier.padding(top = 4.dp)
        )
        Spacer(Modifier.weight(1f))
        Row(
            modifier = Modifier
                .background(Panel, RoundedCornerShape(50))
                .border(1.dp, Line, RoundedCornerShape(50))
                .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(Modifier.size(6.dp).background(Orange, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text("空壳 · 未连接", color = InkDim, fontSize = 11.sp)
        }
    }
}

@Composable
private fun StatusPanel() {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Panel, RoundedCornerShape(16.dp))
            .border(1.dp, Line, RoundedCornerShape(16.dp))
            .padding(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("当前状态", color = Ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text("只读 · 空壳", color = InkFaint, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        }
        Spacer(Modifier.height(8.dp))
        StatusRow("App 进程", "本机运行", Mint)
        StatusRow("车端", "未连接", Amber)
        StatusRow("云端", "未连接", Amber)
        StatusRow("地图 / 点云", "未接入", Amber)
        StatusRow("控制 / 租约", "未实现", Amber)
    }
}

@Composable
private fun StatusRow(label: String, value: String, tone: Color) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = InkFaint, fontSize = 12.sp)
        Spacer(Modifier.weight(1f))
        Text(value, color = tone, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
    }
}

@Composable
private fun PlaceholderCard(label: String, detail: String) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Panel, RoundedCornerShape(16.dp))
            .border(1.dp, Line, RoundedCornerShape(16.dp))
            .padding(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(label, color = Ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            Text("占位", color = Orange, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        }
        Spacer(Modifier.height(6.dp))
        Text(detail, color = InkFaint, fontSize = 12.sp)
        Spacer(Modifier.height(12.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(74.dp)
                .background(Raised, RoundedCornerShape(10.dp))
                .border(1.dp, Line, RoundedCornerShape(10.dp)),
            contentAlignment = Alignment.Center
        ) {
            Text("「${label}」模块尚未接入", color = InkFaint, fontSize = 12.sp)
        }
    }
}

@Composable
private fun BottomTabs(tabs: List<Pair<String, String>>, selected: Int, onSelect: (Int) -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().background(Panel)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(Line))
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            tabs.forEachIndexed { index, tab ->
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clickable { onSelect(index) }
                        .padding(vertical = 6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(
                        Modifier
                            .size(4.dp)
                            .background(if (index == selected) Orange else Color.Transparent, CircleShape)
                    )
                    Spacer(Modifier.height(5.dp))
                    Text(
                        text = tab.first,
                        color = if (index == selected) Ink else InkFaint,
                        fontSize = 12.sp,
                        fontWeight = if (index == selected) FontWeight.SemiBold else FontWeight.Normal
                    )
                }
            }
        }
    }
}
