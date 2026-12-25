package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimeInput
import androidx.compose.material3.TimePickerDefaults
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.APP_CORRECTION_REASON
import com.assetmanagement.app.data.ApiException
import com.assetmanagement.app.data.ExpenseStart
import com.assetmanagement.app.data.HistoryRow
import com.assetmanagement.app.data.PendingItem
import com.assetmanagement.app.data.QuickEntry
import com.assetmanagement.app.data.canCorrect
import com.assetmanagement.app.data.canRetime
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.data.payerFor
import com.assetmanagement.app.data.retimeAt
import com.assetmanagement.app.data.retimeErrorText
import com.assetmanagement.app.data.retimeLabel
import com.assetmanagement.app.data.retimeProblem
import com.assetmanagement.app.data.retimeReasons
import com.assetmanagement.app.data.seoulTime
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.Chip
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.PrimaryButton
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.UUID

/** A full-screen page over the list, with a close button and a title. */
@Composable
private fun EditPage(title: String, onClose: () -> Unit, content: @Composable () -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Column(Modifier.fillMaxSize().background(Palette.Background).statusBarsPadding().navigationBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, "닫기") }
                Text(title, fontSize = 17.sp, fontWeight = FontWeight.Bold)
            }
            content()
        }
    }
}

/** Fixing an expense that waits for approval: everything about it changes in place, as on the web. */
@Composable
fun PendingEditDialog(item: PendingItem, onClose: () -> Unit, onSaved: () -> Unit) {
    EditPage("대기 거래 고치기", onClose) {
        val loader = rememberLoader { AssetApp.instance.api.options() }
        Loaded(loader) { options ->
            val time = seoulTime(item.occurred_at)
            val start = ExpenseStart(item.merchant, item.amount_minor.toLong(), time.toLocalDate(), time.toLocalTime(),
                item.category_id, payerFor(item, options))
            ExpenseForm(options, start, question = "얼마였나요?", onDone = onSaved) { values ->
                AssetApp.instance.api.editPending(item, values)
            }
        }
    }
}

/** A correction went through but the new expense did not: saving again replays the correction and retries it. */
private class HalfCorrected(val reason: Throwable) : Exception(reason)

/**
 * A confirmed transaction: its details, and what the web lets change. The amount, shop and day of a purchase are fixed
 * by a correction that reverses it and the right expense entered again; the category and memo change in place.
 */
@Composable
fun HistoryDetailDialog(row: HistoryRow, onClose: () -> Unit, onChanged: () -> Unit, onRetimed: (newId: String, at: String, what: String) -> Unit = { _, _, _ -> }) {
    var mode by remember { mutableStateOf("detail") }
    var message by remember { mutableStateOf<String?>(null) }
    when (mode) {
        "correct" -> EditPage("금액·가게·날짜 고치기", onClose = { mode = "detail" }) {
            val loader = rememberLoader { AssetApp.instance.api.options() }
            // One id per page, so saving again after a lost response enters the new expense once.
            val requestId = remember { UUID.randomUUID().toString() }
            Loaded(loader) { options ->
                val time = seoulTime(row.date)
                val start = ExpenseStart(row.name, row.amount.toLong(), time.toLocalDate(), time.toLocalTime(),
                    row.categoryAssignments?.singleOrNull()?.currentId ?: row.categories.singleOrNull()?.id, payerFor(row, options))
                ExpenseForm(
                    options, start, question = "얼마였나요?", saveLabel = "고쳐서 저장",
                    notice = "확정된 거래는 바로 바꿀 수 없어요. 저장하면 원래 거래에 정정 기록을 남기고, 고친 내용으로 새 거래를 만들어요.",
                    errorFor = { e ->
                        if (e is HalfCorrected) "원래 거래는 정정했지만 새 거래를 저장하지 못했어요. 저장을 다시 눌러 주세요. (${errorText(e.reason)})"
                        else errorText(e)
                    },
                    onDone = { onChanged(); onClose() },
                ) { v ->
                    val api = AssetApp.instance.api
                    api.reversePurchase(row.id, APP_CORRECTION_REASON)
                    try {
                        api.quickEntry(QuickEntry(requestId, v.merchant, v.amount, v.occurredAt, v.payer.method, v.payer.accountId, v.categoryId, v.payer.cardId))
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        throw HalfCorrected(e)
                    }
                }
            }
        }
        "memo" -> EditPage("메모·태그", onClose = { mode = "detail" }) {
            AnnotationForm(row) { saved -> message = saved; mode = "detail"; onChanged() }
        }
        "retime" -> EditPage("시각 고치기", onClose = { mode = "detail" }) {
            // The detail page then shows the new transaction once the list has it.
            RetimeForm(row) { newId, at, text -> message = text; mode = "detail"; onRetimed(newId, at, kindNames[row.kind] ?: "거래"); onChanged() }
        }
        else -> EditPage("거래 상세", onClose) {
            Detail(row, message, onCorrect = { message = null; mode = "correct" }, onMemo = { message = null; mode = "memo" },
                onRetime = { message = null; mode = "retime" },
                onMoved = { message = "카테고리를 옮겼어요."; onChanged() },
                onReversed = { text -> message = text; onChanged() })
        }
    }
}

@Composable
private fun Detail(
    row: HistoryRow, message: String?, onCorrect: () -> Unit, onMemo: () -> Unit, onRetime: () -> Unit,
    onMoved: () -> Unit, onReversed: (String) -> Unit,
) {
    var moving by remember { mutableStateOf(false) }
    var reversing by remember { mutableStateOf(false) }
    val transfer = row.kind == "own_transfer" && row.currency == "KRW" && !row.reversed
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
        val moved = row.retimed?.let { " · 시각 정정" + if (it.revision > 1) " ${it.revision}회" else "" }.orEmpty()
        Text((if (row.reversed) "정정됨 · " else "") + (kindNames[row.kind] ?: "거래") + moved, color = Palette.Text3, fontSize = 12.5.sp)
        Text(row.name, fontSize = 19.sp, fontWeight = FontWeight.Bold)
        Text(if (row.currency == "KRW") won(row.amount) else "${row.amount} ${row.currency}", fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))
        val time = seoulTime(row.date)
        Line("거래 일시", "${time.year}년 ${time.monthValue}월 ${time.dayOfMonth}일 " + "%02d:%02d".format(time.hour, time.minute),
            sub = row.retimed?.let { "고치기 전 · " + retimeLabel(seoulTime(it.previous), time.year) })
        Line("카테고리", row.categories.joinToString(" · ") { it.name }.ifEmpty { "—" })
        Line("결제 수단", listOfNotNull(row.payment, row.accounts.joinToString(" · ") { it.name }.ifEmpty { null }).distinct().joinToString(" · ").ifEmpty { "—" })
        Line("메모", row.annotation?.memo?.ifBlank { null } ?: "—")
        Line("태그", row.annotation?.tags?.joinToString(" · ")?.ifEmpty { null } ?: "—")
        message?.let { Text(it, color = Palette.Positive, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp)) }
        Spacer(Modifier.height(14.dp))
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (canCorrect(row)) PrimaryButton("금액·가게·날짜 고치기", onClick = onCorrect)
            if (canRetime(row)) Action("시각 고치기", onRetime)
            if (transfer) Action("이체 정정") { reversing = true }
            if (!row.categoryAssignments.isNullOrEmpty()) Action("카테고리 바꾸기") { moving = true }
            Action("메모·태그 수정", onMemo)
        }
        if (row.reversed) Note("정정된 거래는 금액·가게·날짜를 다시 고칠 수 없어요.")
        else if (transfer) Note("잘못 기록된 이체는 정정하면 두 계좌의 잔액이 이체 전으로 돌아가요.")
        else if (!canCorrect(row) && row.kind !in incomingKinds) Note("이 거래는 금액·가게·날짜를 앱에서 고칠 수 없어요. PC 웹에서 정리해 주세요.")
        Spacer(Modifier.height(16.dp))
    }
    if (moving) CategoryMove(row, onClose = { moving = false }, onMoved = { moving = false; onMoved() })
    if (reversing) TransferReversal(row, onClose = { reversing = false }, onDone = { reversing = false; onReversed(it) })
}

/** Correcting a confirmed transfer, with a reason: the original stays and a correction moves the money back. */
@Composable
private fun TransferReversal(row: HistoryRow, onClose: () -> Unit, onDone: (String) -> Unit) {
    var reason by remember { mutableStateOf("같은 이체가 두 번 기록됨") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("이체 정정", fontWeight = FontWeight.Bold) },
        text = {
            Column {
                Text("${won(row.amount)} 이체를 정정할까요? 원래 이체는 남기고 같은 날짜에 되돌리는 기록을 남겨요. 한 번만 할 수 있어요.")
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(reason, { reason = it.take(200) }, label = { Text("정정 사유") }, singleLine = true,
                    enabled = !busy, modifier = Modifier.fillMaxWidth())
                error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && reason.isNotBlank(), onClick = {
                busy = true; error = null
                scope.launch {
                    try {
                        val result = AssetApp.instance.api.reverseTransfer(row.id, reason.trim())
                        val attached = result["attached_movements"]?.toString()?.toIntOrNull() ?: 0
                        val returned = result["returned_movements"]?.toString()?.toIntOrNull() ?: 0
                        onDone(when {
                            attached > 0 -> "이체를 정정했어요. 은행 알림은 이미 기록된 다른 이체에 연결했어요."
                            returned > 0 -> "이체를 정정했어요. 은행 알림은 승인 대기의 입출금 확인으로 돌아갔어요."
                            else -> "이체를 정정했어요."
                        })
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        error = errorText(e)
                    } finally { busy = false }
                }
            }) { Text(if (busy) "정정 중" else "정정하기", color = Palette.Negative) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text("취소", color = Palette.Text2) } },
    )
}

private val kindNames = mapOf(
    "purchase_credit" to "지출", "purchase_debit" to "지출", "purchase_cash" to "지출", "transfer_fee" to "수수료",
    "own_transfer" to "이체", "card_payment" to "카드 대금 납부", "purchase_refund" to "환불", "purchase_reversal" to "정정",
    "balance_adjustment" to "잔액 조정", "income" to "수입", "income_reversal" to "수입 취소", "transfer_reversal" to "이체 정정",
)
private val incomingKinds = setOf("income", "purchase_refund", "purchase_reversal", "income_reversal")

@Composable
private fun Line(label: String, value: String, sub: String? = null) {
    Column {
        Row(Modifier.fillMaxWidth().padding(vertical = 11.dp, horizontal = 2.dp)) {
            Text(label, color = Palette.Text2, fontSize = 14.sp, modifier = Modifier.width(84.dp))
            Column(Modifier.weight(1f)) {
                Text(value, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                sub?.let { Text(it, color = Palette.Text3, fontSize = 12.5.sp) }
            }
        }
        HorizontalDivider(color = Palette.Divider)
    }
}

@Composable
private fun Action(text: String, onClick: () -> Unit) = OutlinedButton(
    onClick = onClick, modifier = Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(14.dp),
) { Text(text, color = Palette.Text, fontWeight = FontWeight.SemiBold) }

@Composable
private fun Note(text: String) = Text(text, color = Palette.Text3, fontSize = 12.5.sp, modifier = Modifier.padding(top = 10.dp))

/** Moving one of the transaction's categories to another, after a confirmation, as the web does. */
@Composable
private fun CategoryMove(row: HistoryRow, onClose: () -> Unit, onMoved: () -> Unit) {
    val assignments = row.categoryAssignments.orEmpty()
    var source by remember { mutableStateOf(assignments.singleOrNull()) }
    var target by remember { mutableStateOf<Pair<String, String>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val loader = rememberLoader { AssetApp.instance.api.options() }
    val from = source
    when {
        from == null -> PickDialog("옮길 카테고리", assignments.map { it.sourceId to it.name },
            onPick = { id -> source = assignments.first { it.sourceId == id } }, onDismiss = onClose)
        target == null -> {
            val options = (loader.state as? com.assetmanagement.app.ui.Load.Ok)?.value
            val categories = options?.categories.orEmpty().filter { it.id != from.currentId }
            CategoryPickDialog("${from.name} → 새 카테고리", categories, selectedId = null,
                onPick = { target = it.id to it.name }, onDismiss = onClose,
                empty = if (options == null) "카테고리를 불러오는 중이에요." else "옮길 수 있는 카테고리가 없어요.")
        }
        else -> AlertDialog(
            onDismissRequest = { if (!busy) onClose() },
            title = { Text("카테고리 옮기기", fontWeight = FontWeight.Bold) },
            text = {
                Column {
                    Text("${from.name}에서 ${target!!.second}(으)로 옮길까요? 카테고리별 집계와 연결된 환불의 분류도 함께 바뀌어요.")
                    error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
                }
            },
            confirmButton = {
                TextButton(enabled = !busy, onClick = {
                    busy = true; error = null
                    scope.launch {
                        try {
                            AssetApp.instance.api.moveCategory(row.id, from.sourceId, from.currentId, target!!.first)
                            onMoved()
                        } catch (e: Exception) {
                            if (e is kotlinx.coroutines.CancellationException) throw e
                            error = errorText(e)
                        } finally { busy = false }
                    }
                }) { Text(if (busy) "옮기는 중" else "옮기기", color = Palette.Brand) }
            },
            dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text("취소", color = Palette.Text2) } },
        )
    }
}

/** The memo and up to ten tags of a confirmed transaction. */
@Composable
private fun AnnotationForm(row: HistoryRow, onSaved: (String) -> Unit) {
    var memo by remember { mutableStateOf(row.annotation?.memo.orEmpty()) }
    var tags by remember { mutableStateOf(row.annotation?.tags.orEmpty().joinToString(", ")) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val parsed = tags.split(',').map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    val valid = parsed.size <= 10 && parsed.all { it.codePointCount(0, it.length) <= 24 }
    val colors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Palette.Brand, unfocusedBorderColor = Palette.Border,
        focusedContainerColor = Palette.Surface, unfocusedContainerColor = Palette.Surface,
    )
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Text(row.name + " · " + won(row.amount), color = Palette.Text2, fontSize = 13.sp, modifier = Modifier.padding(bottom = 10.dp))
            OutlinedTextField(memo, { memo = it.take(1000) }, label = { Text("메모") }, minLines = 3, colors = colors,
                shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(tags, { tags = it }, label = { Text("태그") }, placeholder = { Text("쉼표로 나눠 적기") }, singleLine = true,
                colors = colors, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth())
            if (!valid) Text("태그는 한 개에 24자, 10개까지 쓸 수 있어요.", color = Palette.Negative, fontSize = 12.5.sp, modifier = Modifier.padding(top = 6.dp))
            error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
        }
        PrimaryButton("저장", modifier = Modifier.padding(vertical = 10.dp), enabled = valid, loading = busy) {
            busy = true; error = null
            scope.launch {
                try {
                    AssetApp.instance.api.saveAnnotation(row.id, memo, parsed, row.annotation?.version ?: 0)
                    onSaved("메모와 태그를 저장했어요.")
                } catch (e: Exception) {
                    if (e is kotlinx.coroutines.CancellationException) throw e
                    error = if ((e as? ApiException)?.status == 409) "다른 곳에서 메모가 바뀌었어요. 적은 내용을 복사해 두고 새로 고침해 주세요." else errorText(e)
                } finally { busy = false }
            }
        }
    }
}

/**
 * Moving a confirmed transaction to the right date and time, as on the web: the date comes from the calendar, the
 * minute is typed, a reason is picked or written, and a confirmation shows the change before it is saved.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RetimeForm(row: HistoryRow, onDone: (newId: String, at: String, message: String) -> Unit) {
    val current = remember(row.id) { seoulTime(row.date) }
    var date by remember { mutableStateOf(current.toLocalDate()) }
    var time by remember { mutableStateOf(current.toLocalTime().withSecond(0).withNano(0)) }
    var reason by remember { mutableStateOf("") }
    var picking by remember { mutableStateOf<String?>(null) }
    var confirming by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    // One request id per filled-in request, so saving again after a lost response moves the transaction once.
    var request by remember { mutableStateOf<Pair<String, String>?>(null) }
    val scope = rememberCoroutineScope()
    val thisYear = remember { LocalDate.now(seoulZone).year }
    val untouched = date == current.toLocalDate() && time == current.toLocalTime().withSecond(0).withNano(0)
    val problem = retimeProblem(current, date, time, OffsetDateTime.now(seoulZone))
    val next = OffsetDateTime.parse(retimeAt(date, time))
    val what = kindNames[row.kind] ?: "거래"
    val colors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Palette.Brand, unfocusedBorderColor = Palette.Border,
        focusedContainerColor = Palette.Surface, unfocusedContainerColor = Palette.Surface,
    )
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Text(row.name + " · " + won(row.amount), color = Palette.Text2, fontSize = 13.sp, modifier = Modifier.padding(bottom = 10.dp))
            AppCard(padding = PaddingValues(horizontal = 14.dp, vertical = 2.dp)) {
                PickLine("지금 기록", retimeLabel(current, thisYear))
                PickLine("새 날짜", "${if (date.year != thisYear) "${date.year}년 " else ""}${date.monthValue}월 ${date.dayOfMonth}일",
                    enabled = !busy) { picking = "date" }
                PickLine("새 시각", "%02d:%02d".format(time.hour, time.minute), enabled = !busy, last = true) { picking = "time" }
            }
            Text(
                when { untouched -> "새 날짜나 시각을 골라 주세요."; problem != null -> problem; else -> retimeLabel(current, thisYear) + " → " + retimeLabel(next, thisYear) },
                color = if (problem != null && !untouched) Palette.Negative else Palette.Text3, fontSize = 12.5.sp,
                modifier = Modifier.padding(top = 8.dp, start = 2.dp),
            )
            Spacer(Modifier.height(14.dp))
            OutlinedTextField(reason, { reason = it.take(200) }, label = { Text("사유") }, placeholder = { Text("왜 고치는지 적어 주세요") },
                singleLine = true, enabled = !busy, colors = colors, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                retimeReasons.forEach { item -> Chip(item, reason == item) { if (!busy) reason = item } }
            }
            Note("시각만 바뀌어요. 금액·계좌·카드·카테고리·메모는 그대로 다시 기록하고, 원래 기록은 정정 기록과 함께 목록에서 숨겨요.")
            error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp)) }
        }
        PrimaryButton("시각 고치기", modifier = Modifier.padding(vertical = 10.dp), enabled = problem == null && reason.isNotBlank(), loading = busy) {
            error = null; confirming = true
        }
    }
    when (picking) {
        "date" -> DatePick(date, { date = it; picking = null }, { picking = null })
        "time" -> TimePick(time, { time = it; picking = null }, { picking = null })
    }
    if (confirming) AlertDialog(
        onDismissRequest = { if (!busy) confirming = false },
        containerColor = Palette.Surface,
        title = { Text("시각을 고칠까요?", fontWeight = FontWeight.Bold) },
        text = {
            Column {
                Text(retimeLabel(current, thisYear), color = Palette.Text2)
                Text("→ " + retimeLabel(next, thisYear), fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(10.dp))
                Text("원래 기록은 정정 기록과 함께 목록에서 숨기고, 같은 내용을 새 시각에 다시 기록해요.")
            }
        },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                val text = reason.trim()
                val at = retimeAt(date, time)
                // The minute may have become the future while the page was open.
                retimeProblem(current, date, time, OffsetDateTime.now(seoulZone))?.let { error = it; confirming = false; return@TextButton }
                val fingerprint = "${row.id}|$at|$text"
                val id = request?.takeIf { it.first == fingerprint }?.second ?: UUID.randomUUID().toString()
                request = fingerprint to id
                busy = true
                scope.launch {
                    try {
                        val result = AssetApp.instance.api.retime(row.id, at, text, id)
                        val newId = (result["transaction_id"] as? JsonPrimitive)?.content ?: row.id
                        confirming = false
                        onDone(newId, at, "$what 시각을 ${retimeLabel(next, thisYear)}(으)로 고쳤어요.")
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        error = retimeErrorText(e); confirming = false
                    } finally { busy = false }
                }
            }) { Text(if (busy) "고치는 중" else "고치기", color = Palette.Brand, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = { confirming = false }) { Text("취소", color = Palette.Text2) } },
    )
}

/** The hour and minute typed on the keyboard, in 24-hour time. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimePick(current: LocalTime, onPick: (LocalTime) -> Unit, onDismiss: () -> Unit) {
    val state = rememberTimePickerState(initialHour = current.hour, initialMinute = current.minute, is24Hour = true)
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Palette.Surface,
        title = { Text("시각", color = Palette.Text2, fontSize = 13.sp) },
        text = {
            TimeInput(state, colors = TimePickerDefaults.colors(
                timeSelectorSelectedContainerColor = Palette.Accent, timeSelectorSelectedContentColor = Palette.Brand,
                timeSelectorUnselectedContainerColor = Palette.SurfaceMuted, timeSelectorUnselectedContentColor = Palette.Text,
            ))
        },
        confirmButton = {
            TextButton(onClick = { onPick(LocalTime.of(state.hour, state.minute)) }) { Text("확인", color = Palette.Brand, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("닫기", color = Palette.Text2) } },
    )
}

/** A label and value; with [onClick] the row opens a picker. */
@Composable
private fun PickLine(label: String, value: String, enabled: Boolean = true, last: Boolean = false, onClick: (() -> Unit)? = null) {
    Column {
        Row(
            Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(enabled = enabled, onClick = onClick) else Modifier)
                .padding(vertical = 13.dp, horizontal = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Palette.Text2, fontSize = 14.sp, modifier = Modifier.weight(1f))
            Text(value, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = if (onClick != null) Palette.Text else Palette.Text2)
            if (onClick != null) Icon(Icons.Outlined.ChevronRight, null, tint = Palette.Text3, modifier = Modifier.size(18.dp))
        }
        if (!last) HorizontalDivider(color = Palette.Divider)
    }
}

private val seoulZone: ZoneId = ZoneId.of("Asia/Seoul")
