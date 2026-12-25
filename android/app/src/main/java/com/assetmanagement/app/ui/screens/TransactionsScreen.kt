package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.ApiException
import com.assetmanagement.app.data.ApprovalItem
import com.assetmanagement.app.data.BankMovements
import com.assetmanagement.app.data.HistoryRow
import com.assetmanagement.app.data.PendingItem
import com.assetmanagement.app.data.categoryTags
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.data.matchesCategory
import com.assetmanagement.app.data.matchesSearch
import com.assetmanagement.app.data.monthRange
import com.assetmanagement.app.data.movedNotice
import com.assetmanagement.app.data.movementUnits
import com.assetmanagement.app.data.seoulMonth
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.Chip
import com.assetmanagement.app.ui.ErrorBox
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Loading
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.PrimaryButton
import com.assetmanagement.app.ui.categoryIcon
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.util.UUID

private val seoul = ZoneId.of("Asia/Seoul")
private fun seoulDate(iso: String): LocalDate = runCatching {
    OffsetDateTime.parse(iso).atZoneSameInstant(seoul).toLocalDate()
}.getOrElse { LocalDate.parse(iso.take(10)) }

private fun dayLabel(date: LocalDate): String {
    val today = LocalDate.now(seoul)
    val prefix = when (date) { today -> "오늘 · "; today.minusDays(1) -> "어제 · "; else -> "" }
    return "$prefix${date.monthValue}월 ${date.dayOfMonth}일"
}

private val paymentNames = mapOf("credit_card" to "신용카드", "debit_card" to "체크카드", "cash" to "현금")

@Composable
fun TransactionsScreen(onWeb: (String, String) -> Unit, onPendingCount: (Int) -> Unit) {
    var tab by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Text("거래", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.padding(start = 16.dp, top = 14.dp, bottom = 10.dp))
        Segmented(listOf("승인 대기", "확정 내역"), tab, Modifier.padding(horizontal = 16.dp)) { tab = it }
        Spacer(Modifier.height(10.dp))
        if (tab == 0) PendingTab(onWeb, onPendingCount) else HistoryTab()
    }
}

@Composable
fun Segmented(labels: List<String>, selected: Int, modifier: Modifier = Modifier, onSelect: (Int) -> Unit) {
    Row(modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Palette.SurfaceMuted).padding(3.dp)) {
        labels.forEachIndexed { index, label ->
            val on = index == selected
            Box(
                Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(if (on) Palette.Surface else Palette.SurfaceMuted)
                    .clickable { onSelect(index) }.padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) { Text(label, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = if (on) Palette.Text else Palette.Text2) }
        }
    }
}

@Composable
private fun PendingTab(onWeb: (String, String) -> Unit, onPendingCount: (Int) -> Unit) {
    val api = AssetApp.instance.api
    val loader = rememberLoader {
        coroutineScope {
            val review = async { api.pending("pending_review") }
            val duplicates = async { api.pending("duplicate_suspected") }
            // Bank deposits and withdrawals are listed too; if they cannot load, the expenses still show.
            val movements = async { runCatching { api.bankMovements() }.getOrDefault(BankMovements()) }
            (review.await() + duplicates.await()).sortedByDescending { it.occurred_at } to movements.await()
        }
    }
    when (val state = loader.state) {
        Load.Loading -> Loading()
        is Load.Failed -> ErrorBox(state.message, loader.reload)
        is Load.Ok -> PendingList(state.value.first, state.value.second, onWeb, loader.reload, onPendingCount)
    }
}

@Composable
private fun PendingList(
    items: List<PendingItem>, movements: BankMovements, onWeb: (String, String) -> Unit, reload: () -> Unit, onPendingCount: (Int) -> Unit,
) {
    val approvable = items.filter { it.status == "pending_review" }
    var selected by remember(items) { mutableStateOf(approvable.map { it.id }.toSet()) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<PendingItem?>(null) }
    var dismissing by remember { mutableStateOf<PendingItem?>(null) }
    val scope = rememberCoroutineScope()
    val movementCount = movementUnits(movements.movements).size
    LaunchedEffect(items, movementCount) { onPendingCount(items.size + movementCount) }
    editing?.let { item ->
        PendingEditDialog(item, onClose = { editing = null }, onSaved = { editing = null; message = "거래를 고쳤어요."; reload() })
    }

    dismissing?.let { item ->
        DismissDialog(item, onClose = { dismissing = null }, onDone = { dismissing = null; message = "기록하지 않기로 했어요."; reload() })
    }

    if (items.isEmpty() && movementCount == 0) {
        Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Outlined.CheckCircle, null, tint = Palette.Positive, modifier = Modifier.size(40.dp))
            Spacer(Modifier.height(8.dp))
            Text("승인할 거래가 없어요", fontWeight = FontWeight.Bold)
            message?.let { Text(it, color = Palette.Text2, fontSize = 13.sp) }
        }
        return
    }

    val groups = items.groupBy { seoulDate(it.occurred_at) }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp)) {
            item {
                message?.let { Text(it, color = Palette.Positive, fontSize = 13.sp, modifier = Modifier.padding(bottom = 6.dp)) }
                if (movementCount > 0) Box(Modifier.padding(bottom = 8.dp)) {
                    BankMovementsCard(movements) { done -> message = done; reload() }
                }
                if (items.isNotEmpty()) Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("${items.size}건", color = Palette.Text3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    val all = selected.size == approvable.size && approvable.isNotEmpty()
                    Text(if (all) "선택 해제" else "전체 선택", color = Palette.Brand, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.clickable { selected = if (all) emptySet() else approvable.map { it.id }.toSet() }.padding(4.dp))
                }
            }
            groups.forEach { (date, rows) ->
                item(key = date.toString()) {
                    Text(dayLabel(date), color = Palette.Text3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(top = 8.dp, bottom = 4.dp, start = 2.dp))
                    AppCard(padding = PaddingValues(horizontal = 14.dp, vertical = 2.dp)) {
                        rows.forEachIndexed { index, item ->
                            if (index > 0) HorizontalDivider(color = Palette.Divider)
                            PendingRow(item, item.id in selected,
                                onToggle = { selected = if (item.id in selected) selected - item.id else selected + item.id },
                                onOpen = {
                                    // Duplicates are compared on the web; other won expenses open for fixing here.
                                    if (item.status == "duplicate_suspected" || item.currency != "KRW") onWeb("/transactions?tab=review", "거래 검토")
                                    else editing = item
                                },
                                onDismiss = { dismissing = item })
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(8.dp)) }
        }
        val chosen = approvable.filter { it.id in selected }
        val total = chosen.filter { it.currency == "KRW" }.sumOf { it.amount_minor.toLong() }
        if (items.isNotEmpty()) Box(Modifier.background(Palette.Background).padding(horizontal = 16.dp, vertical = 10.dp)) {
            PrimaryButton(
                if (chosen.isEmpty()) "승인할 거래를 골라 주세요" else "선택한 ${chosen.size}건 승인 · ${won(total)}",
                enabled = chosen.isNotEmpty(), loading = busy,
            ) {
                busy = true; message = null
                scope.launch {
                    message = try {
                        var done = 0
                        var stale = 0
                        for (batch in chosen.chunked(20)) {
                            val result = AssetApp.instance.api.approve(batch.map { ApprovalItem(it.id, it.version, UUID.randomUUID().toString()) })
                            done += result.results.count { it.status == 200 }
                            stale += result.results.count { it.status == 409 }
                        }
                        listOfNotNull("${done}건을 승인했어요.", if (stale > 0) "${stale}건은 이미 바뀌어 건너뛰었어요." else null).joinToString(" ")
                    } catch (e: Exception) {
                        errorText(e)
                    }
                    busy = false
                    reload()
                }
            }
        }
    }
}

@Composable
private fun PendingRow(item: PendingItem, checked: Boolean, onToggle: () -> Unit, onOpen: () -> Unit, onDismiss: () -> Unit) {
    val duplicate = item.status == "duplicate_suspected"
    ListRow(
        icon = null,
        title = item.merchant,
        subtitle = null,
        modifier = Modifier.clickable(onClick = onOpen),
        leading = {
            // The box picks the expense for approval; the rest of the row opens it.
            Box(Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = !duplicate, onClick = onToggle).padding(4.dp)) {
                CheckBox(checked && !duplicate, enabled = !duplicate)
            }
        },
        trailing = { Text("-" + won(item.amount_minor), fontWeight = FontWeight.Bold, fontSize = 14.sp) },
    )
    Row(Modifier.padding(start = 41.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        when {
            duplicate -> Pill("중복 의심 · 웹에서 확인", Palette.WarningBg, Palette.Warning)
            item.category == null -> Pill("분류 필요", Palette.WarningBg, Palette.Warning)
            else -> Pill(item.category.name)
        }
        Text(item.card?.name ?: item.account?.name ?: paymentNames[item.payment_method].orEmpty(), color = Palette.Text3, fontSize = 12.sp,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        // Duplicates are settled on the web, next to the expense they may repeat.
        if (!duplicate) Text("기록하지 않기", color = Palette.Text3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
            modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onDismiss).padding(horizontal = 6.dp, vertical = 4.dp))
    }
}

/** Asks once before an expense is taken off the approval list. */
@Composable
private fun DismissDialog(item: PendingItem, onClose: () -> Unit, onDone: () -> Unit) {
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("이 거래를 기록하지 않을까요?") },
        text = {
            Column {
                Text("${item.merchant} · " + if (item.currency == "KRW") won(item.amount_minor) else "${item.amount_minor} ${item.currency}",
                    fontWeight = FontWeight.SemiBold)
                Text("승인 대기에서 빠지고 지출로 잡히지 않아요.", fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
                error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                busy = true; error = null
                scope.launch {
                    try {
                        AssetApp.instance.api.dismissPending(item)
                        onDone()
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        error = if ((e as? ApiException)?.code == "HTTP_404") "서버가 아직 이 기능을 지원하지 않아요. 잠시 뒤에 다시 해 주세요."
                            else errorText(e)
                    }
                    busy = false
                }
            }) { Text(if (busy) "빼는 중…" else "기록하지 않기", color = Palette.Negative) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text("취소") } },
    )
}


@Composable
private fun CheckBox(checked: Boolean, enabled: Boolean) {
    Box(
        Modifier.size(22.dp).clip(RoundedCornerShape(7.dp))
            .background(if (checked) Palette.Brand else if (enabled) Palette.Surface else Palette.SurfaceMuted)
            .border(2.dp, if (checked) Palette.Brand else Palette.Border, RoundedCornerShape(7.dp)),
        contentAlignment = Alignment.Center,
    ) { if (checked) Icon(Icons.Filled.Check, null, tint = androidx.compose.ui.graphics.Color.White, modifier = Modifier.size(15.dp)) }
}

private val incoming = setOf("income", "purchase_refund", "purchase_reversal")

/**
 * This month's confirmed transactions. Typing or picking a category tag searches the last 12 months instead, which
 * load once, the first time, and stay for the rest of the visit so later searches filter on the phone.
 */
@Composable
private fun HistoryTab() {
    var query by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf<String?>(null) }
    val filtering = query.isNotBlank() || category != null
    var wantYear by rememberSaveable { mutableStateOf(false) }
    if (filtering) wantYear = true
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    // The transaction whose time was just fixed, and the list it was in, while the list reloads with its replacement.
    var held by remember { mutableStateOf<Pair<HistoryRow, List<HistoryRow>?>?>(null) }
    // A transaction whose time moved out of this month: the notice, and its month once the owner asks to see it.
    var moved by remember { mutableStateOf<MovedOut?>(null) }
    var viewingMoved by remember { mutableStateOf(false) }
    val movedMonth = moved?.takeIf { viewingMoved }?.let { m ->
        rememberLoader(m.id) { monthRange(m.month).let { (from, to) -> AssetApp.instance.api.history(from, to).rows } }
    }
    val month = rememberLoader { AssetApp.instance.api.history().rows }
    val year = if (wantYear) rememberLoader {
        val today = LocalDate.now(seoul)
        val from = today.minusMonths(11).withDayOfMonth(1)
        AssetApp.instance.api.history(from.toString(), today.withDayOfMonth(today.lengthOfMonth()).toString()).rows
    } else null
    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(
            query, { query = it.take(50) },
            singleLine = true,
            placeholder = { Text("가게, 카테고리, 카드, 메모, 금액으로 찾기") },
            leadingIcon = { Icon(Icons.Outlined.Search, null, tint = Palette.Text3) },
            trailingIcon = {
                if (query.isNotEmpty()) IconButton(onClick = { query = "" }) { Icon(Icons.Outlined.Close, "검색어 지우기", tint = Palette.Text3) }
            },
            shape = RoundedCornerShape(12.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Palette.Brand, unfocusedBorderColor = Palette.Border,
                focusedContainerColor = Palette.Surface, unfocusedContainerColor = Palette.Surface,
            ),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        )
        // Tags come from the 12 months once they are here, else from this month, so the row is never empty for long.
        val tagRows = (year?.state as? Load.Ok)?.value ?: (month.state as? Load.Ok)?.value
        if (tagRows != null) CategoryTags(categoryTags(tagRows, category), category) { category = it }
        Spacer(Modifier.height(4.dp))
        val loader = if (filtering) year!! else month
        // The open transaction is looked up in the list as it loads, so the page shows what a save changed.
        val rows = (loader.state as? Load.Ok)?.value
        // After a time fix the page follows the new transaction; until the list reloads it keeps showing the old one.
        val movedRows = (movedMonth?.state as? Load.Ok)?.value
        val open = openId?.let { id -> rows?.firstOrNull { it.id == id } ?: movedRows?.firstOrNull { it.id == id } }
            ?: held?.takeIf { it.second === rows }?.first
        if (open != null) HistoryDetailDialog(open, onClose = { openId = null; held = null },
            onChanged = { month.reload(); year?.reload(); movedMonth?.reload() },
            onRetimed = { newId, at, what ->
                // This month's list cannot show a transaction moved to another month, so the page closes and the list says
                // where it went. A move within the month, or while searching 12 months, keeps the page on the new one.
                val notice = if (filtering) null else movedNotice(what, at, YearMonth.now(seoul))
                if (notice == null) { held = open to rows; openId = newId }
                else { openId = null; held = null; viewingMoved = false; moved = MovedOut(newId, seoulMonth(at), notice) }
            })
        moved?.takeIf { !filtering }?.let { m ->
            MovedNotice(m.text, loading = viewingMoved && movedMonth?.state is Load.Loading,
                error = when (val state = movedMonth?.state) {
                    is Load.Failed -> state.message
                    is Load.Ok -> if (state.value.none { it.id == m.id }) "옮긴 거래를 찾지 못했어요." else null
                    else -> null
                },
                onOpen = { if (viewingMoved) movedMonth?.reload(); viewingMoved = true; openId = m.id },
                onDismiss = { moved = null; viewingMoved = false })
        }
        when (val state = loader.state) {
            Load.Loading -> Loading()
            is Load.Failed -> ErrorBox(state.message, loader.reload)
            is Load.Ok -> {
                if (!filtering) {
                    if (state.value.isEmpty()) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text("이번 달 확정 거래가 없어요", color = Palette.Text2)
                    } else HistoryList(state.value) { openId = it.id }
                    return@Column
                }
                val found = state.value.filter { matchesCategory(it, category) && matchesSearch(it, query) }
                if (found.isEmpty()) {
                    val what = listOfNotNull(category, query.trim().ifEmpty { null }?.let { "“$it”" }).joinToString(" · ")
                    Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                        Text("최근 12개월에서 $what 거래가 없어요", color = Palette.Text2)
                    }
                } else HistoryList(found, header = listOfNotNull("최근 12개월", category, "${found.size}건").joinToString(" · ")) { openId = it.id }
            }
        }
    }
}

/** A fixed transaction now in [month], outside the month the list shows. */
private data class MovedOut(val id: String, val month: YearMonth, val text: String)

/** Says a fixed transaction left this month's list, with a button that opens it from its own month. */
@Composable
private fun MovedNotice(text: String, loading: Boolean, error: String?, onOpen: () -> Unit, onDismiss: () -> Unit) {
    AppCard(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp), padding = PaddingValues(start = 14.dp, top = 10.dp, end = 4.dp, bottom = 4.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Text(text, color = Palette.Positive, fontSize = 13.sp, modifier = Modifier.weight(1f).padding(top = 4.dp))
            IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) { Icon(Icons.Outlined.Close, "안내 닫기", tint = Palette.Text3, modifier = Modifier.size(18.dp)) }
        }
        error?.let { Text(it, color = Palette.Negative, fontSize = 12.5.sp, modifier = Modifier.padding(top = 4.dp)) }
        TextButton(onClick = onOpen, enabled = !loading, modifier = Modifier.align(Alignment.End)) {
            Text(if (loading) "불러오는 중" else "옮긴 거래 보기 ›", color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
        }
    }
}

/** One row of category tags; the picked one shows first so it stays in view, and tapping it again clears it. */
@Composable
private fun CategoryTags(tags: List<String>, selected: String?, onSelect: (String?) -> Unit) {
    if (tags.isEmpty()) return
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
        item { Chip("전체", selected == null) { onSelect(null) } }
        items(tags, key = { it }) { tag -> Chip(tag, tag == selected, categoryIcon(tag)) { onSelect(if (tag == selected) null else tag) } }
    }
}

@Composable
private fun HistoryList(rows: List<HistoryRow>, header: String? = null, onOpen: (HistoryRow) -> Unit) {
    val groups = rows.groupBy { seoulDate(it.date) }
    LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp)) {
        if (header != null) item {
            Text(header, color = Palette.Text3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 2.dp, top = 2.dp))
        }
        groups.forEach { (date, dayRows) ->
            item(key = date.toString()) {
                Text(if (header != null && date.year != LocalDate.now(seoul).year) "${date.year}년 " + dayLabel(date) else dayLabel(date),
                    color = Palette.Text3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(top = 8.dp, bottom = 4.dp, start = 2.dp))
                AppCard(padding = PaddingValues(horizontal = 14.dp, vertical = 2.dp)) {
                    dayRows.forEachIndexed { index, row ->
                        if (index > 0) HorizontalDivider(color = Palette.Divider)
                        HistoryItem(row) { onOpen(row) }
                    }
                }
            }
        }
        item { Spacer(Modifier.height(12.dp)) }
    }
}

@Composable
private fun HistoryItem(row: HistoryRow, onOpen: () -> Unit) {
    val category = row.categories.firstOrNull()?.name
    val plus = row.kind in incoming
    ListRow(categoryIcon(category), row.name, listOfNotNull(if (row.reversed) "정정됨" else null, category, row.payment).joinToString(" · ").ifEmpty { null },
        modifier = Modifier.clickable(onClick = onOpen)) {
        Spacer(Modifier.width(6.dp))
        Text((if (plus) "+" else "") + won(row.amount), fontWeight = FontWeight.Bold, fontSize = 14.sp,
            color = if (plus) Palette.Positive else Palette.Text)
    }
}
