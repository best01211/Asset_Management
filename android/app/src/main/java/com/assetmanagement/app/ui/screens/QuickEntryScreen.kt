package com.assetmanagement.app.ui.screens

import com.assetmanagement.app.ui.CategoryArtwork

import com.assetmanagement.app.ui.ThousandsTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Backspace
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.ActivityOptions
import com.assetmanagement.app.data.CategoryOption
import com.assetmanagement.app.data.Income
import com.assetmanagement.app.data.ExpenseStart
import com.assetmanagement.app.data.ExpenseValues
import com.assetmanagement.app.data.PurchaseOptions
import com.assetmanagement.app.data.occurredAt
import com.assetmanagement.app.data.calendarDay
import com.assetmanagement.app.data.calendarMillis
import com.assetmanagement.app.data.pickableDay
import com.assetmanagement.app.data.payersWith
import com.assetmanagement.app.data.groupCategories
import com.assetmanagement.app.data.QuickEntry
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.Chip
import com.assetmanagement.app.ui.ErrorBox
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Loading
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.PrimaryButton
import com.assetmanagement.app.ui.categoryIcon
import com.assetmanagement.app.ui.rememberLoader
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

@Composable
fun QuickEntryScreen(onClose: () -> Unit, initialTab: Int = 0) {
    var tab by remember { mutableStateOf(initialTab.coerceIn(0, 2)) }
    Column(Modifier.fillMaxSize().navigationBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, "닫기") }
            Segmented(listOf("지출", "수입", "이체"), tab, Modifier.weight(1f)) { tab = it }
            Spacer(Modifier.width(48.dp))
        }
        when (tab) {
            0 -> {
                val loader = rememberLoader { AssetApp.instance.api.options() }
                Loaded(loader) { NewExpenseForm(it, onClose) }
            }
            1 -> {
                val loader = rememberLoader { AssetApp.instance.api.income(YearMonth.now(seoul).toString()) }
                Loaded(loader) { IncomeForm(it, onClose) }
            }
            else -> {
                val loader = rememberLoader { AssetApp.instance.api.activityOptions() }
                Loaded(loader) { TransferForm(it, onClose) }
            }
        }
    }
}

private val seoul: ZoneId = ZoneId.of("Asia/Seoul")

@Composable
internal fun <T> Loaded(loader: com.assetmanagement.app.ui.Loader<T>, content: @Composable (T) -> Unit) {
    when (val state = loader.state) {
        Load.Loading -> Loading()
        is Load.Failed -> ErrorBox(state.message, loader.reload)
        is Load.Ok -> content(state.value)
    }
}

/** "2026-12-08T14:03:00+09:00": the picked day at the current Seoul time, never in the future. */
private fun seoulAt(date: LocalDate): String =
    OffsetDateTime.of(date, LocalTime.now(seoul).withNano(0), ZoneOffset.ofHours(9)).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

/** The shared layout of the three tabs: question, big amount, form fields, keypad and save button. */
@Composable
private fun AmountForm(
    question: String,
    amount: String,
    onAmount: (String) -> Unit,
    error: String?,
    saveEnabled: Boolean,
    busy: Boolean,
    onSave: () -> Unit,
    saveLabel: String = "저장",
    fields: @Composable () -> Unit,
) {
    val number = remember { NumberFormat.getNumberInstance(Locale.KOREA) }
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            Text(question, color = Palette.Text2, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
            Text(
                (if (amount.isEmpty()) "0" else number.format(amount.toLong())) + "원",
                fontSize = 38.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center,
                color = if (amount.isEmpty()) Palette.Text3 else Palette.Text, modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(10.dp))
            fields()
            error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
        }
        Keypad { key -> onAmount(if (key == "del") amount.dropLast(1) else (amount + key).trimStart('0').take(11)) }
        PrimaryButton(saveLabel, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp), enabled = saveEnabled, loading = busy, onClick = onSave)
    }
}

private fun dayLabel(date: LocalDate): String {
    val today = LocalDate.now(seoul)
    return when (date) { today -> "오늘 "; today.minusDays(1) -> "어제 "; else -> "" } +
        (if (date.year != today.year) "${date.year}년 " else "") + "${date.monthValue}월 ${date.dayOfMonth}일"
}

/**
 * A month calendar opened on [current]. Any day up to today in Seoul can be picked, so an expense being fixed can stay
 * on its own day however old it is; later days are greyed out.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DatePick(current: LocalDate, onPick: (LocalDate) -> Unit, onDismiss: () -> Unit) {
    val today = remember { LocalDate.now(seoul) }
    val state = rememberDatePickerState(
        initialSelectedDateMillis = calendarMillis(current.coerceAtMost(today)),
        yearRange = 2000..today.year,
        selectableDates = object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long) = pickableDay(utcTimeMillis, today)
            override fun isSelectableYear(year: Int) = year <= today.year
        },
    )
    val colors = DatePickerDefaults.colors(
        containerColor = Palette.Surface,
        selectedDayContainerColor = Palette.Brand,
        todayDateBorderColor = Palette.Brand,
        todayContentColor = Palette.Brand,
        selectedYearContainerColor = Palette.Brand,
    )
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = { state.selectedDateMillis?.let { onPick(calendarDay(it)) } }, enabled = state.selectedDateMillis != null) {
                Text("확인", color = Palette.Brand, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("닫기", color = Palette.Text2) } },
        colors = colors,
    ) {
        DatePicker(
            state,
            colors = colors,
            showModeToggle = false,
            title = { Text("날짜", color = Palette.Text2, fontSize = 13.sp, modifier = Modifier.padding(start = 24.dp, top = 16.dp)) },
            headline = {
                Text(
                    state.selectedDateMillis?.let { dayLabel(calendarDay(it)) } ?: "날짜를 골라 주세요",
                    fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 24.dp, bottom = 8.dp),
                )
            },
        )
    }
}

@Composable
private fun IncomeForm(data: Income, onDone: () -> Unit) {
    var amount by remember { mutableStateOf("") }
    var payer by remember { mutableStateOf("") }
    var categoryId by remember { mutableStateOf(data.categories.firstOrNull()?.id) }
    var accountId by remember { mutableStateOf(data.accounts.firstOrNull()?.id) }
    var date by remember { mutableStateOf(LocalDate.now(seoul)) }
    var picking by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val requestId = remember { UUID.randomUUID().toString() }
    val scope = rememberCoroutineScope()

    AmountForm("얼마 받았나요?", amount, { amount = it }, error, amount.isNotEmpty() && categoryId != null && accountId != null, busy, onSave = {
        busy = true; error = null
        scope.launch {
            try {
                AssetApp.instance.api.recordIncome(requestId, categoryId!!, accountId!!, amount.toLong(), seoulAt(date), payer.trim())
                onDone()
            } catch (e: Exception) { error = errorText(e) } finally { busy = false }
        }
    }) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val shown = data.categories.take(5)
            shown.forEach { c -> Chip(c.name, categoryId == c.id, categoryIcon(c.name)) { categoryId = c.id } }
            if (data.categories.size > shown.size) {
                val other = data.categories.firstOrNull { it.id == categoryId && it !in shown }
                Chip(other?.name ?: "더보기", other != null) { picking = "category" }
            }
        }
        Spacer(Modifier.height(6.dp))
        Field("입금처") { TextInput(payer, { payer = it.take(100) }, "회사, 보낸 사람") }
        Field("입금 계좌", onClick = { picking = "account" }) { Value(data.accounts.firstOrNull { it.id == accountId }?.name ?: "계좌 없음") }
        Field("날짜", onClick = { picking = "date" }) { Value(dayLabel(date)) }
    }

    when (picking) {
        "category" -> PickDialog("수입 분류", data.categories.map { it.id to it.name }, onPick = { categoryId = it; picking = null }, onDismiss = { picking = null })
        "account" -> PickDialog("입금 계좌", data.accounts.map { it.id to it.name }, onPick = { accountId = it; picking = null }, onDismiss = { picking = null })
        "date" -> DatePick(date, { date = it; picking = null }, { picking = null })
    }
}

@Composable
private fun TransferForm(data: ActivityOptions, onDone: () -> Unit) {
    val accounts = remember(data) { data.accounts.filter { it.kind == "asset" && it.active } }
    var amount by remember { mutableStateOf("") }
    var from by remember { mutableStateOf(accounts.getOrNull(0)?.id) }
    var to by remember { mutableStateOf(accounts.getOrNull(1)?.id) }
    var fee by remember { mutableStateOf("") }
    var feeCategory by remember { mutableStateOf(data.categories.firstOrNull { "수수료" in it.name }?.id) }
    var date by remember { mutableStateOf(LocalDate.now(seoul)) }
    var picking by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val requestId = remember { UUID.randomUUID().toString() }
    val scope = rememberCoroutineScope()
    val feeValue = fee.toLongOrNull() ?: 0
    val name = { id: String? -> accounts.firstOrNull { it.id == id }?.name ?: "계좌 고르기" }

    AmountForm(
        "얼마 옮겼나요?", amount, { amount = it }, error,
        amount.isNotEmpty() && from != null && to != null && from != to && (feeValue == 0L || feeCategory != null), busy,
        onSave = {
            busy = true; error = null
            scope.launch {
                try {
                    AssetApp.instance.api.transfer(requestId, from!!, to!!, amount.toLong(), feeValue, feeCategory, seoulAt(date))
                    onDone()
                } catch (e: Exception) { error = errorText(e) } finally { busy = false }
            }
        },
    ) {
        Field("보낸 계좌", onClick = { picking = "from" }) { Value(name(from)) }
        Field("받은 계좌", onClick = { picking = "to" }) { Value(name(to)) }
        Field("수수료") { TextInput(fee, { v -> fee = v.filter(Char::isDigit).trimStart('0').take(9) }, "없음", numeric = true) }
        if (feeValue > 0) Field("수수료 분류", onClick = { picking = "fee" }) {
            Value(data.categories.firstOrNull { it.id == feeCategory }?.name ?: "분류 고르기")
        }
        Field("날짜", onClick = { picking = "date" }) { Value(dayLabel(date)) }
        if (from != null && from == to) Text("보낸 계좌와 받은 계좌가 같아요.", color = Palette.Negative, fontSize = 12.5.sp, modifier = Modifier.padding(top = 6.dp))
        if (accounts.size < 2) Text("이체하려면 계좌가 두 개 이상 필요해요.", color = Palette.Text3, fontSize = 12.5.sp, modifier = Modifier.padding(top = 6.dp))
    }

    when (picking) {
        "from" -> PickDialog("보낸 계좌", accounts.map { it.id to it.name }, onPick = { from = it; picking = null }, onDismiss = { picking = null })
        "to" -> PickDialog("받은 계좌", accounts.map { it.id to it.name }, onPick = { to = it; picking = null }, onDismiss = { picking = null })
        "fee" -> CategoryPickDialog("수수료 분류", data.categories, feeCategory,
            onPick = { feeCategory = it.id; picking = null }, onDismiss = { picking = null })
        "date" -> DatePick(date, { date = it; picking = null }, { picking = null })
    }
}

@Composable
private fun TextInput(value: String, onChange: (String) -> Unit, placeholder: String, numeric: Boolean = false) {
    BasicTextField(
        value, onChange, singleLine = true,
        textStyle = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End, color = Palette.Text),
        keyboardOptions = if (numeric) KeyboardOptions(keyboardType = KeyboardType.Number) else KeyboardOptions.Default,
        visualTransformation = if (numeric) ThousandsTransformation else VisualTransformation.None,
        modifier = Modifier.width(200.dp),
        decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterEnd) {
                if (value.isEmpty()) Text(placeholder, color = Palette.Text3, fontSize = 14.sp)
                inner()
            }
        },
    )
}

/** The + entry: a new expense, saved and approved at once. */
@Composable
private fun NewExpenseForm(options: PurchaseOptions, onDone: () -> Unit) {
    // One id per form: a retry after a lost response saves the same expense once.
    var requestId by remember { mutableStateOf(UUID.randomUUID().toString()) }
    ExpenseForm(options, start = null, question = "얼마 썼나요?", onDone = onDone) { v ->
        try {
            AssetApp.instance.api.quickEntry(QuickEntry(requestId, v.merchant, v.amount, v.occurredAt, v.payer.method, v.payer.accountId, v.categoryId, v.payer.cardId))
        } catch (e: com.assetmanagement.app.data.ApiException) {
            if (e.code == "MANUAL_REQUEST_CONFLICT") requestId = UUID.randomUUID().toString()
            throw e
        }
    }
}

/**
 * An expense: amount, category, shop, way to pay and day. Empty for a new expense, or filled from [start] when it fixes
 * one, keeping its time of day unless the day changes. [onSave] stores it; what it throws shows through [errorFor].
 */
@Composable
fun ExpenseForm(
    options: PurchaseOptions,
    start: ExpenseStart?,
    question: String,
    onDone: () -> Unit,
    saveLabel: String = "저장",
    notice: String? = null,
    errorFor: (Throwable) -> String = ::errorText,
    onSave: suspend (ExpenseValues) -> Unit,
) {
    val ways = remember(options) { payersWith(options, start?.payer) }
    var amount by remember { mutableStateOf(start?.amount?.toString().orEmpty()) }
    var merchant by remember { mutableStateOf(start?.merchant.orEmpty()) }
    var categoryId by remember { mutableStateOf(start?.categoryId?.takeIf { id -> options.categories.any { it.id == id } }) }
    val selectedCategory = options.categories.firstOrNull { it.id == categoryId }
    var payer by remember { mutableStateOf(start?.payer?.let { p -> ways.firstOrNull { it.same(p) } } ?: ways.firstOrNull()) }
    var date by remember { mutableStateOf(start?.date ?: LocalDate.now(seoul)) }
    var picking by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    AmountForm(
        question, amount, { amount = it }, error,
        amount.isNotEmpty() && merchant.isNotBlank() && categoryId != null && payer != null, busy,
        saveLabel = saveLabel,
        onSave = {
            // The expense keeps its time of day on its own day; on another day it takes the time now, as a new one does.
            val time = if (start != null && date == start.date) start.time else LocalTime.now(seoul)
            val values = ExpenseValues(merchant.trim(), amount.toLong(), occurredAt(date, time), payer!!, categoryId!!)
            busy = true; error = null
            scope.launch {
                try {
                    onSave(values)
                    onDone()
                } catch (e: Exception) {
                    if (e is kotlinx.coroutines.CancellationException) throw e
                    error = errorFor(e)
                } finally {
                    busy = false
                }
            }
        },
    ) {
        notice?.let {
            Text(it, color = Palette.Text2, fontSize = 12.5.sp, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                .background(Palette.SurfaceMuted).padding(10.dp))
            Spacer(Modifier.height(10.dp))
        }
        Field("분류", onClick = { picking = "category" }) {
            Value(selectedCategory?.let { "${it.group ?: "기타"} · ${it.name}" } ?: "대분류 선택")
        }
        Spacer(Modifier.height(6.dp))
        Field("내용") { TextInput(merchant, { merchant = it.take(200) }, "가게 이름") }
        Field("결제 수단", onClick = { picking = "payer" }) { Value(payer?.label ?: "결제 수단 없음") }
        Field("날짜", onClick = { picking = "date" }) { Value(dayLabel(date)) }
    }

    when (picking) {
        "payer" -> PickDialog("결제 수단", ways.mapIndexed { i, p -> i.toString() to p.label },
            onPick = { payer = ways[it.toInt()]; picking = null }, onDismiss = { picking = null })
        "category" -> CategoryPickDialog("지출 분류", options.categories, categoryId,
            onPick = { categoryId = it.id; picking = null }, onDismiss = { picking = null })
        "date" -> DatePick(date, { date = it; picking = null }, { picking = null })
    }
}

@Composable
private fun Field(label: String, onClick: (() -> Unit)? = null, content: @Composable () -> Unit) {
    Column {
        Row(
            Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(vertical = 12.dp, horizontal = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Palette.Text2, fontSize = 14.sp, modifier = Modifier.weight(1f))
            content()
        }
        HorizontalDivider(color = Palette.Divider)
    }
}

@Composable
private fun Value(text: String) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(text, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    Icon(Icons.Outlined.ExpandMore, null, tint = Palette.Text3, modifier = Modifier.size(16.dp))
}

@Composable
private fun Keypad(onKey: (String) -> Unit) {
    val rows = listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf("00", "0", "del"))
    Column(Modifier.padding(horizontal = 16.dp)) {
        rows.forEach { row ->
            Row {
                row.forEach { key ->
                    Box(
                        Modifier.weight(1f).height(50.dp).clip(RoundedCornerShape(12.dp)).clickable { onKey(key) },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (key == "del") Icon(Icons.AutoMirrored.Outlined.Backspace, "지우기", tint = Palette.Text)
                        else Text(key, fontSize = 22.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

@Composable
internal fun CategoryPickDialog(
    title: String,
    categories: List<CategoryOption>,
    selectedId: String?,
    onPick: (CategoryOption) -> Unit,
    onDismiss: () -> Unit,
    empty: String = "고를 분류가 없어요.",
) {
    val groups = remember(categories) { groupCategories(categories) }
    var expanded by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title, fontWeight = FontWeight.Bold) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (groups.isEmpty()) Text(empty, color = Palette.Text2)
                groups.forEach { (name, items) ->
                    val open = expanded == name
                    Row(
                        Modifier.fillMaxWidth().clickable { expanded = if (open) null else name }
                            .semantics { stateDescription = if (open) "펼쳐짐" else "접힘" }
                            .padding(vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CategoryArtwork(name)
                        Spacer(Modifier.width(10.dp))
                        Text(name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                        if (items.any { it.id == selectedId }) Text("선택됨", color = Palette.Brand, fontSize = 13.sp)
                        Icon(Icons.Outlined.ExpandMore, null, Modifier.rotate(if (open) 180f else 0f))
                    }
                    if (open) {
                        items.forEach { category ->
                            Text(category.name, color = if (category.id == selectedId) Palette.Brand else Palette.Text,
                                modifier = Modifier.fillMaxWidth().background(Palette.SurfaceMuted)
                                    .clickable { onPick(category) }.padding(horizontal = 16.dp, vertical = 12.dp))
                        }
                    }
                    HorizontalDivider(color = Palette.Divider)
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("닫기", color = Palette.Brand) } },
    )
}

@Composable
fun PickDialog(
    title: String,
    items: List<Pair<String, String>>,
    onPick: (String) -> Unit,
    onDismiss: () -> Unit,
    empty: String = "고를 항목이 없어요. 웹에서 먼저 등록해 주세요.",
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title, fontWeight = FontWeight.Bold) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (items.isEmpty()) Text(empty, color = Palette.Text2)
                items.forEach { (id, label) ->
                    Text(label, fontSize = 15.sp, modifier = Modifier.fillMaxWidth().clickable { onPick(id) }.padding(vertical = 12.dp))
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("닫기", color = Palette.Brand) } },
    )
}
