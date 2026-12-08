package com.assetmanagement.app.ui.screens

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Apps
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.capture.EventQueue
import com.assetmanagement.app.capture.SyncWorker
import com.assetmanagement.app.data.CardOption
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.PrimaryButton
import com.assetmanagement.app.ui.rememberLoader

/**
 * Turn on notification access, and link each bank or card app to the card it pays with.
 * Apps show up here after they post their first payment-like notification.
 */
@Composable
fun CaptureSettingsScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val app = AssetApp.instance
    var refresh by remember { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) refresh++ }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val enabled = remember(refresh) { NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName) }
    var links by remember { mutableStateOf(app.settings.cardApps) }
    val seen = remember(refresh) { app.settings.seenApps }
    val waiting = remember(refresh) { EventQueue.get(context).count() }
    val cards = rememberLoader { app.api.options().cards.filter { it.active } }
    var picking by remember { mutableStateOf<String?>(null) }

    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "뒤로") }
            Text("결제 알림 수집", fontSize = 17.sp, fontWeight = FontWeight.Bold)
        }
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AppCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("알림 접근 권한", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    if (enabled) Pill("켜짐", Palette.PositiveBg, Palette.Positive) else Pill("꺼짐", Palette.WarningBg, Palette.Warning)
                }
                Text(
                    "은행·카드 앱이 보낸 결제 알림에서 금액·가게·시간만 읽어 대기 거래로 올려요. 알림 원문은 폰 밖으로 보내지 않아요. " +
                        "알림을 받지 못한 결제는 모을 수 없어요.",
                    style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 8.dp),
                )
                if (!enabled) PrimaryButton("알림 접근 허용하러 가기") {
                    context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                }
            }

            AppCard {
                Text("앱과 카드 연결", style = MaterialTheme.typography.titleMedium)
                Text("연결한 앱의 알림만 읽어요. 결제 알림을 한 번 받으면 앱이 여기에 나타나요.", style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = 2.dp, bottom = 6.dp))
                val packages = (links.keys + seen.map { it.packageName }).distinct()
                if (packages.isEmpty()) Text("아직 결제 알림을 보낸 앱이 없어요.", color = Palette.Text3, fontSize = 13.sp)
                val cardList = (cards.state as? Load.Ok<List<CardOption>>)?.value.orEmpty()
                packages.forEachIndexed { index, pkg ->
                    if (index > 0) HorizontalDivider(color = Palette.Divider)
                    val label = seen.firstOrNull { it.packageName == pkg }?.label ?: pkg
                    val card = cardList.firstOrNull { it.id == links[pkg] }
                    ListRow(Icons.Outlined.Apps, label, card?.name ?: if (links[pkg] != null) "연결된 카드" else "카드를 골라 주세요",
                        modifier = Modifier.clickable { picking = pkg }) {
                        Text(if (links[pkg] != null) "변경" else "연결", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                    }
                }
            }

            AppCard {
                ListRow(Icons.Outlined.CloudUpload, "보내지 못한 알림 ${waiting}건",
                    if (waiting == 0) "모두 서버에 보냈어요" else "인터넷에 연결되면 자동으로 다시 보내요")
                if (waiting > 0) Text("지금 보내기", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp,
                    modifier = Modifier.fillMaxWidth().clickable { SyncWorker.enqueue(context); refresh++ }.padding(vertical = 6.dp))
            }
        }
    }

    picking?.let { pkg ->
        val cardList = (cards.state as? Load.Ok<List<CardOption>>)?.value.orEmpty()
        PickDialog(
            "이 앱의 결제 카드",
            cardList.map { it.id to it.name } + ("" to "연결 끊기"),
            onPick = { id ->
                links = if (id.isEmpty()) links - pkg else links + (pkg to id)
                app.settings.cardApps = links
                picking = null
            },
            onDismiss = { picking = null },
        )
    }
}
