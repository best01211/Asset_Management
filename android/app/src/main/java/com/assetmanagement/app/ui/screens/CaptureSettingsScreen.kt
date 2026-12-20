package com.assetmanagement.app.ui.screens

import android.content.Intent
import android.os.PowerManager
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
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.text.input.KeyboardType
import com.assetmanagement.app.data.CardLink
import com.assetmanagement.app.data.SeenApp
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.capture.CaptureState
import com.assetmanagement.app.capture.EventQueue
import com.assetmanagement.app.capture.Heartbeat
import com.assetmanagement.app.capture.ServerStatus
import com.assetmanagement.app.capture.shortTime
import com.assetmanagement.app.capture.SyncWorker
import com.assetmanagement.app.capture.linkedAccountIds
import com.assetmanagement.app.capture.linkedCardIds
import com.assetmanagement.app.capture.rememberCaptureState
import com.assetmanagement.app.data.AccountLink
import com.assetmanagement.app.data.PurchaseOptions
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.PrimaryButton
import com.assetmanagement.app.ui.rememberLoader

/**
 * Turn on notification access, and link each card app to the cards it pays with and each bank app to the accounts
 * whose deposits and withdrawals it reports. Apps show up here after they post their first payment-like notification.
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
    val capture = rememberCaptureState()
    val server by Heartbeat.status.collectAsStateWithLifecycle()
    val slept by Heartbeat.slept.collectAsStateWithLifecycle()
    // Once the user has read why the app stopped, the home screen stops saying so.
    DisposableEffect(Unit) { onDispose { Heartbeat.dismissSlept() } }
    val unrestricted = remember(refresh) {
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)
    }
    var links by remember { mutableStateOf(app.settings.cardLinks) }
    fun save(next: Map<String, List<CardLink>>) {
        links = next.filterValues { it.isNotEmpty() }
        app.settings.cardLinks = links
        // Payments that arrived before the app was linked go out now, with the card just linked.
        val queue = EventQueue.get(context)
        if (links.entries.sumOf { (pkg, cards) -> queue.release(pkg, cards) } > 0) SyncWorker.enqueue(context)
        refresh++
    }
    var accountLinks by remember { mutableStateOf(app.settings.accountLinks) }
    fun saveAccounts(next: Map<String, List<AccountLink>>) {
        accountLinks = next.filterValues { it.isNotEmpty() }
        app.settings.accountLinks = accountLinks
        // Deposits and withdrawals that arrived before the app was linked go out now, with the account just linked.
        val queue = EventQueue.get(context)
        if (accountLinks.entries.sumOf { (pkg, list) -> queue.releaseMovements(pkg, list) } > 0) SyncWorker.enqueue(context)
        refresh++
    }
    val seen = remember(refresh) { app.settings.seenApps }
    val hidden = remember(refresh) { app.settings.hiddenApps }
    var showHidden by remember { mutableStateOf(false) }
    val waiting = remember(refresh) { EventQueue.get(context).count() }
    val held = remember(refresh) { EventQueue.get(context).heldByApp() }
    val options = rememberLoader { app.api.options() }
    val loaded = (options.state as? Load.Ok<PurchaseOptions>)?.value
    val cardList = loaded?.cards.orEmpty().filter { it.active }
    val accountList = loaded?.accounts.orEmpty().filter { it.kind == "asset" }
    /** The app a card or account is being added to. */
    var adding by remember { mutableStateOf<String?>(null) }
    /** The app and card whose last four digits are being edited. */
    var editing by remember { mutableStateOf<Pair<String, String>?>(null) }
    /** The app and account whose number digits are being edited. */
    var editingAccount by remember { mutableStateOf<Pair<String, String>?>(null) }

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
                    when (capture) {
                        CaptureState.CONNECTED -> Pill("받는 중", Palette.PositiveBg, Palette.Positive)
                        CaptureState.CONNECTING -> Pill("연결 확인 중")
                        CaptureState.LOST -> Pill("끊김", Palette.WarningBg, Palette.Warning)
                        CaptureState.OFF -> Pill("꺼짐", Palette.WarningBg, Palette.Warning)
                    }
                }
                Text(
                    "은행·카드 앱이 보낸 결제 알림에서 금액·가게·시간만 읽어 대기 거래로 올려요. 알림 원문은 폰 밖으로 보내지 않아요. " +
                        "알림을 받지 못한 결제는 모을 수 없어요.",
                    style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 8.dp),
                )
                val openAccess = { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
                if (capture == CaptureState.OFF) PrimaryButton("알림 접근 허용하러 가기", onClick = openAccess)
                if (capture == CaptureState.LOST) {
                    Text(
                        "권한은 켜져 있지만 휴대폰이 알림을 넘겨주지 않아요. 자동으로 다시 연결해 봤지만 되지 않았어요. " +
                            "설정에서 이 앱의 알림 접근을 껐다가 다시 켜 주세요.",
                        fontSize = 13.sp, color = Palette.WarningText, modifier = Modifier.padding(bottom = 8.dp),
                    )
                    PrimaryButton("알림 접근 설정 열기", onClick = openAccess)
                    TextButton(onClick = { app.checkListener() }) { Text("다시 연결해 보기") }
                }
                if (capture == CaptureState.CONNECTED) {
                    val last = shortTime(server?.last_notification_at, java.time.ZoneId.systemDefault())
                    val quiet = server?.status == ServerStatus.NO_NOTIFICATIONS
                    if (last != null || quiet) Text(
                        (last?.let { "마지막으로 모은 결제 알림: $it. " } ?: "") +
                            if (quiet) "하루 넘게 결제 알림이 없었어요. 그동안 결제가 없었다면 괜찮아요." else "",
                        style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(bottom = 4.dp),
                    )
                }
                slept?.let { hours ->
                    // The phone stopped the app; battery settings are what keeps it from happening again.
                    Text(
                        "휴대폰이 이 앱을 ${hours}시간 동안 멈춰 두어서 그동안 온 결제 알림을 받지 못했어요. " +
                            if (unrestricted) "배터리 최적화에서는 이미 빠져 있어요. 설정 > 배터리 > 백그라운드 사용 한도에서 " +
                                "이 앱을 '절전 예외 앱'에 넣어 주세요."
                            else "아래에서 배터리 최적화를 꺼 주세요.",
                        fontSize = 13.sp, color = Palette.WarningText, modifier = Modifier.padding(vertical = 4.dp),
                    )
                }
                if (capture != CaptureState.OFF && !unrestricted) {
                    Text(
                        "휴대폰이 배터리를 아끼려고 이 앱을 멈추면 알림을 놓칠 수 있어요. 배터리 최적화에서 이 앱을 빼 두면 덜 끊겨요.",
                        style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 4.dp),
                    )
                    TextButton(onClick = {
                        runCatching { context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
                    }) { Text("배터리 최적화 설정 열기") }
                }
            }

            AppCard {
                Text("앱과 카드·계좌 연결", style = MaterialTheme.typography.titleMedium)
                Text(
                    "결제 알림을 한 번 받으면 앱이 여기에 나타나요. 카드 앱은 카드를, 은행 앱은 입출금을 받을 계좌를 연결해 주세요. " +
                        "연결하기 전에 온 알림은 폰에 ${EventQueue.HOLD_DAYS}일 동안 보관했다가 연결하면 보내요. " +
                        "한 앱에 카드가 여러 장이면 끝 4자리를, 계좌가 여러 개면 알림에 나오는 계좌번호 일부를 넣어 주세요.",
                    style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 2.dp, bottom = 6.dp),
                )
                val packages = (links.keys + accountLinks.keys + seen.map { it.packageName }).distinct()
                    .filter { pkg -> pkg in links || pkg in accountLinks || hidden.none { it.packageName == pkg } }
                if (packages.isEmpty()) Text("아직 결제 알림을 보낸 앱이 없어요.", color = Palette.Text3, fontSize = 13.sp)
                packages.forEachIndexed { index, pkg ->
                    if (index > 0) HorizontalDivider(color = Palette.Divider)
                    val label = seen.firstOrNull { it.packageName == pkg }?.label ?: pkg
                    val linked = links[pkg].orEmpty()
                    val linkedAccounts = accountLinks[pkg].orEmpty()
                    val none = linked.isEmpty() && linkedAccounts.isEmpty()
                    ListRow(Icons.Outlined.Apps, label, when {
                        none -> held[pkg]?.let { "카드나 계좌를 연결하면 기다리던 알림 ${it}건을 보내요" } ?: "카드나 계좌를 골라 주세요"
                        else -> listOfNotNull(
                            linked.size.takeIf { it > 0 }?.let { "카드 ${it}장" },
                            linkedAccounts.size.takeIf { it > 0 }?.let { "계좌 ${it}개" },
                        ).joinToString(" · ") + held[pkg]?.let { " · 기다리는 알림 ${it}건" }.orEmpty()
                    }, modifier = Modifier.clickable { adding = pkg }) {
                        // An app that is not a card or bank app can be hidden; the hidden list below brings it back.
                        if (none) Text("숨기기", color = Palette.Text3, fontWeight = FontWeight.SemiBold, fontSize = 13.sp,
                            modifier = Modifier.clickable {
                                app.settings.hideApp(seen.firstOrNull { it.packageName == pkg } ?: SeenApp(pkg, label, 0))
                                refresh++
                            }.padding(horizontal = 10.dp, vertical = 6.dp))
                        Text(if (none) "연결" else "추가", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                    }
                    linked.forEach { link ->
                        val name = cardList.firstOrNull { it.id == link.cardId }?.name ?: "연결된 카드"
                        val digits = link.last4?.let { "끝 $it" } ?: if (linked.size > 1) "끝 4자리를 넣어 주세요" else "끝 4자리 없음"
                        Row(
                            Modifier.fillMaxWidth().clickable { editing = pkg to link.cardId }.padding(start = 48.dp, top = 4.dp, bottom = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(name, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                                Text(digits, fontSize = 12.sp,
                                    color = if (link.last4 == null && linked.size > 1) Palette.Warning else Palette.Text3)
                            }
                            Text("변경", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        }
                    }
                    if (linked.size > 1 && linked.any { it.last4 == null }) Text(
                        "끝 4자리가 없는 카드는 구별할 수 없어요. 구별하지 못한 결제는 웹의 알림 복구 목록에 남아요.",
                        fontSize = 12.sp, color = Palette.Warning, modifier = Modifier.padding(start = 48.dp, bottom = 8.dp),
                    )
                    linkedAccounts.forEach { link ->
                        val name = accountList.firstOrNull { it.id == link.accountId }?.name ?: "연결된 계좌"
                        val digits = link.digits?.let { "계좌번호 $it 포함" } ?: if (linkedAccounts.size > 1) "계좌번호 일부를 넣어 주세요" else "입출금 알림을 받아요"
                        Row(
                            Modifier.fillMaxWidth().clickable { editingAccount = pkg to link.accountId }
                                .padding(start = 48.dp, top = 4.dp, bottom = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text("계좌 · $name", fontSize = 14.sp, fontWeight = FontWeight.Medium)
                                Text(digits, fontSize = 12.sp,
                                    color = if (link.digits == null && linkedAccounts.size > 1) Palette.Warning else Palette.Text3)
                            }
                            Text("변경", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        }
                    }
                }
            }

            AppCard {
                ListRow(Icons.Outlined.CloudUpload, "보내지 못한 알림 ${waiting}건",
                    if (waiting == 0) "모두 서버에 보냈어요" else "인터넷에 연결되면 자동으로 다시 보내요")
                if (waiting > 0) Text("지금 보내기", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp,
                    modifier = Modifier.fillMaxWidth().clickable { SyncWorker.enqueue(context); refresh++ }.padding(vertical = 6.dp))
            }

            // Last on the screen and folded by default: hidden apps are rarely needed, only to undo a mistake.
            if (hidden.isNotEmpty()) AppCard {
                ListRow(Icons.Outlined.VisibilityOff, "숨긴 앱 ${hidden.size}개", if (showHidden) "잘못 숨긴 앱을 다시 보이게 할 수 있어요" else null,
                    modifier = Modifier.clickable { showHidden = !showHidden }) {
                    Icon(if (showHidden) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                        if (showHidden) "숨긴 앱 접기" else "숨긴 앱 펼치기", tint = Palette.Text3)
                }
                if (showHidden) {
                    Text(
                        "카드 결제와 상관없어서 목록에서 뺀 앱이에요. 숨긴 앱의 결제 알림도 폰에 ${EventQueue.HOLD_DAYS}일 동안 보관하니, " +
                            "잘못 숨겼다면 다시 보이게 한 뒤 카드를 연결하면 돼요.",
                        style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(bottom = 6.dp),
                    )
                    hidden.forEach { item ->
                        HorizontalDivider(color = Palette.Divider)
                        ListRow(null, item.label,
                            held[item.packageName]?.let { "보관 중인 결제 ${it}건" } ?: "보관 중인 결제 없음") {
                            Text("다시 보이기", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp,
                                modifier = Modifier.clickable { app.settings.showApp(item.packageName); refresh++ }
                                    .padding(start = 10.dp, top = 6.dp, bottom = 6.dp))
                        }
                    }
                }
            }
        }
    }

    adding?.let { pkg ->
        val linked = links[pkg].orEmpty()
        val linkedAccounts = accountLinks[pkg].orEmpty()
        // A card or account already tracked through any app is left out, so nothing arrives from two apps.
        val takenCards = linkedCardIds(links)
        val takenAccounts = linkedAccountIds(accountLinks)
        PickDialog(
            "이 앱이 알려 주는 카드·계좌",
            cardList.filter { it.id !in takenCards }.map { "card:${it.id}" to "카드 · ${it.name}" } +
                accountList.filter { it.id !in takenAccounts }.map { "account:${it.id}" to "계좌 · ${it.name}" },
            onPick = { choice ->
                val id = choice.substringAfter(':')
                adding = null
                if (choice.startsWith("card:")) {
                    save(links + (pkg to linked + CardLink(id)))
                    // A second card needs digits to tell the two apart.
                    if (linked.isNotEmpty()) editing = pkg to id
                } else {
                    saveAccounts(accountLinks + (pkg to linkedAccounts + AccountLink(id)))
                    if (linkedAccounts.isNotEmpty()) editingAccount = pkg to id
                }
            },
            onDismiss = { adding = null },
            empty = when {
                options.state is Load.Failed -> "카드와 계좌를 불러오지 못했어요."
                cardList.isEmpty() && accountList.isEmpty() -> "등록된 카드나 계좌가 없어요. 웹에서 먼저 등록해 주세요."
                else -> "모든 카드와 계좌가 이미 다른 앱과 연결돼 있어요. 옮기려면 그 앱에서 눌러 연결을 먼저 끊어 주세요."
            },
        )
    }
    editingAccount?.let { (pkg, accountId) ->
        val linked = accountLinks[pkg].orEmpty()
        val link = linked.firstOrNull { it.accountId == accountId }
        if (link != null) CardDigitsDialog(
            cardName = accountList.firstOrNull { it.id == accountId }?.name ?: "연결된 계좌",
            initial = link.digits.orEmpty(),
            taken = linked.filter { it.accountId != accountId }.mapNotNull { it.digits }.toSet(),
            prompt = "입출금 알림에 나오는 계좌번호 일부를 넣어 주세요. 예: 입출금(7298) → 7298, 1002-343-325*** → 325",
            placeholder = "7298",
            maxDigits = 14,
            unlinkLabel = "이 계좌 연결 끊기",
            duplicateText = "이 앱의 다른 계좌와 번호가 같아요.",
            onSave = { digits ->
                saveAccounts(accountLinks + (pkg to linked.map { if (it.accountId == accountId) it.copy(digits = digits) else it }))
                editingAccount = null
            },
            onUnlink = {
                saveAccounts(accountLinks + (pkg to linked.filter { it.accountId != accountId }))
                editingAccount = null
            },
            onDismiss = { editingAccount = null },
        )
    }
    editing?.let { (pkg, cardId) ->
        val linked = links[pkg].orEmpty()
        val link = linked.firstOrNull { it.cardId == cardId }
        if (link != null) CardDigitsDialog(
            cardName = cardList.firstOrNull { it.id == cardId }?.name ?: "연결된 카드",
            initial = link.last4.orEmpty(),
            taken = linked.filter { it.cardId != cardId }.mapNotNull { it.last4 }.toSet(),
            onSave = { digits ->
                save(links + (pkg to linked.map { if (it.cardId == cardId) it.copy(last4 = digits) else it }))
                editing = null
            },
            onUnlink = {
                save(links + (pkg to linked.filter { it.cardId != cardId }))
                editing = null
            },
            onDismiss = { editing = null },
        )
    }
}

/**
 * The digits a card's or account's notifications show, so one app's several cards or accounts can be told apart.
 * A card takes exactly its last four digits; an account any part of its number of at least three digits.
 */
@Composable
private fun CardDigitsDialog(
    cardName: String, initial: String, taken: Set<String>,
    onSave: (String?) -> Unit, onUnlink: () -> Unit, onDismiss: () -> Unit,
    prompt: String = "결제 알림에 나오는 카드 끝 4자리를 넣어 주세요. 예: 신한카드(1234)승인 → 1234",
    placeholder: String = "1234",
    maxDigits: Int = 4,
    unlinkLabel: String = "이 카드 연결 끊기",
    duplicateText: String = "이 앱의 다른 카드와 끝 4자리가 같아요.",
) {
    var digits by remember { mutableStateOf(initial) }
    val duplicate = digits in taken
    val complete = if (maxDigits == 4) digits.length == 4 else digits.length >= 3
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(cardName, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(prompt, fontSize = 13.sp, color = Palette.Text2)
                OutlinedTextField(
                    digits, { value -> digits = value.filter(Char::isDigit).take(maxDigits) },
                    singleLine = true, placeholder = { Text(placeholder) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Brand),
                    isError = duplicate,
                    supportingText = { if (duplicate) Text(duplicateText) },
                    modifier = Modifier.fillMaxWidth(),
                )
                TextButton(onClick = onUnlink) { Text(unlinkLabel, color = Palette.Negative) }
            }
        },
        confirmButton = {
            TextButton(onClick = { onSave(digits.ifEmpty { null }) }, enabled = (digits.isEmpty() || complete) && !duplicate) {
                Text("저장", color = Palette.Brand)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("닫기", color = Palette.Text2) } },
    )
}
