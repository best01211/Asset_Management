package com.assetmanagement.app.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.Alarm
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.PieChart
import androidx.compose.material.icons.outlined.Repeat
import androidx.compose.material.icons.outlined.Savings
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.Summarize
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.work.WorkManager
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.capture.CaptureState
import com.assetmanagement.app.capture.rememberCaptureState
import com.assetmanagement.app.Routes
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.shortDate
import com.assetmanagement.app.ui.won
import com.assetmanagement.app.summary.DailySummaryWorker
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.IconTile
import com.assetmanagement.app.ui.Palette
import androidx.compose.foundation.layout.PaddingValues

@Composable
fun MoreScreen(onOpen: (String) -> Unit, onCapture: () -> Unit, onSignedOut: () -> Unit) {
    val context = LocalContext.current
    val app = AssetApp.instance
    val capture = rememberCaptureState()
    var summaryOn by remember { mutableStateOf(app.settings.summaryEnabled) }
    var hour by remember { mutableStateOf(app.settings.summaryHour) }
    var pickingTime by remember { mutableStateOf(false) }
    var confirmSignOut by remember { mutableStateOf(false) }
    val askPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    // Short figures beside the menu items; the menu works without them.
    val summary = (rememberLoader { app.api.menu() }.state as? Load.Ok)?.value

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("전체", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.padding(top = 14.dp))
        AppCard(padding = PaddingValues(vertical = 12.dp)) {
            Row(Modifier.fillMaxWidth()) {
                Shortcut("자산", Icons.Outlined.AccountBalanceWallet) { onOpen(Routes.ASSETS) }
                Shortcut("예산", Icons.Outlined.PieChart) { onOpen(Routes.BUDGET) }
                Shortcut("투자", Icons.Outlined.Insights) { onOpen(Routes.INVESTMENTS) }
                Shortcut("결산", Icons.Outlined.Summarize) { onOpen(Routes.CLOSING) }
            }
        }
        Group("돈 관리") {
            MenuRow(Icons.Outlined.Savings, "수입", value = summary?.income_minor?.let { "이번 달 ${won(it)}" }) { onOpen(Routes.INCOME) }
            MenuRow(Icons.Outlined.Repeat, "정기 결제", value = summary?.recurring_left?.let { "남은 ${it}건" }) { onOpen(Routes.RECURRING) }
            MenuRow(Icons.Outlined.TrackChanges, "목표 저축", value = summary?.goals_active?.let { "${it}개 진행 중" }) { onOpen(Routes.GOALS) }
            MenuRow(Icons.Outlined.Description, "카드 명세서·할부", value = summary?.statement_due?.let { "${shortDate(it)} 납부" }) { onOpen(Routes.STATEMENTS) }
        }
        Group("앱 설정") {
            MenuRow(Icons.Outlined.NotificationsActive, "결제 알림 수집",
                value = when (capture) {
                    CaptureState.OFF -> "꺼짐"
                    CaptureState.LOST -> "끊김"
                    else -> "켜짐 · 앱 ${app.settings.cardLinks.size}개"
                }, onClick = onCapture)
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Alarm, null, tint = Palette.Brand, modifier = Modifier.size(19.dp))
                Spacer(Modifier.width(11.dp))
                Column(Modifier.weight(1f).clickable(enabled = summaryOn) { pickingTime = true }) {
                    Text("하루 요약 알림", fontSize = 14.5.sp)
                    Text(if (summaryOn) "매일 ${hour}:00 · 눌러서 시간 바꾸기" else "꺼짐", fontSize = 12.sp, color = Palette.Text3)
                }
                Switch(
                    summaryOn,
                    onCheckedChange = { on ->
                        summaryOn = on
                        app.settings.summaryEnabled = on
                        if (on) {
                            DailySummaryWorker.schedule(context, hour, 0)
                            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                                != PackageManager.PERMISSION_GRANTED) askPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        } else DailySummaryWorker.cancel(context)
                    },
                    colors = SwitchDefaults.colors(checkedTrackColor = Palette.Brand),
                )
            }
            HorizontalDivider(color = Palette.Divider)
            MenuRow(Icons.Outlined.SmartToy, "AI 금융 비서") { onOpen(Routes.ASSISTANT) }
            MenuRow(Icons.AutoMirrored.Outlined.Logout, "로그아웃", value = app.auth.email) { confirmSignOut = true }
        }
    }

    if (pickingTime) {
        PickDialog("하루 요약 알림 시간", (18..23).map { it.toString() to "${it}:00" }, onPick = {
            hour = it.toInt(); app.settings.summaryHour = hour; app.settings.summaryMinute = 0
            DailySummaryWorker.schedule(context, hour, 0); pickingTime = false
        }, onDismiss = { pickingTime = false })
    }
    if (confirmSignOut) {
        AlertDialog(
            onDismissRequest = { confirmSignOut = false },
            title = { Text("로그아웃할까요?", fontWeight = FontWeight.Bold) },
            text = { Text("이 폰에 남은 보내지 않은 결제 알림은 다시 로그인하면 이어서 보내요.") },
            confirmButton = {
                TextButton(onClick = {
                    app.auth.clear()
                    WorkManager.getInstance(context).cancelAllWork()
                    android.webkit.CookieManager.getInstance().removeAllCookies(null)
                    onSignedOut()
                }) { Text("로그아웃", color = Palette.Negative, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { confirmSignOut = false }) { Text("취소", color = Palette.Brand) } },
        )
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.Shortcut(label: String, icon: ImageVector, onClick: () -> Unit) {
    Column(Modifier.weight(1f).clickable(onClick = onClick).padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        IconTile(icon, Palette.Accent, Palette.Brand, size = 42)
        Spacer(Modifier.height(5.dp))
        Text(label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun Group(title: String, content: @Composable () -> Unit) {
    AppCard(padding = PaddingValues(horizontal = 14.dp, vertical = 4.dp)) {
        Text(title, fontSize = 12.sp, color = Palette.Text3, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
        content()
    }
}

@Composable
private fun MenuRow(icon: ImageVector, label: String, value: String? = null, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Palette.Brand, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(11.dp))
        Text(label, fontSize = 14.5.sp, modifier = Modifier.weight(1f))
        if (value != null) Text(value, fontSize = 12.sp, color = Palette.Text3)
        Icon(Icons.Outlined.ChevronRight, null, tint = Palette.Text3, modifier = Modifier.padding(start = 2.dp).size(16.dp))
    }
}
