package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Work
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.Income
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.CardHeader
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.EmptyLine
import com.assetmanagement.app.ui.HeroCard
import com.assetmanagement.app.ui.HeroLine
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.MonthSwitcher
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.categoryIcon
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.shortDate
import com.assetmanagement.app.ui.signedWon
import com.assetmanagement.app.ui.won
import com.assetmanagement.app.ui.wonText
import kotlinx.coroutines.launch
import java.time.OffsetDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.util.UUID

@Composable
fun IncomeScreen(onBack: () -> Unit, onAdd: () -> Unit) {
    val now = remember { YearMonth.now(ZoneId.of("Asia/Seoul")) }
    var month by remember { mutableStateOf(now) }
    val loader = rememberLoader(month) { AssetApp.instance.api.income(month.toString()) }
    var receiving by remember { mutableStateOf<Income.Recurring?>(null) }

    DetailScreen("수입", loader, onBack, action = "+ 수입 입력", onAction = onAdd, trailing = { MonthSwitcher(month, { month = it }, max = now) }) { d ->
        val change = d.received_minor.toLong() - d.previous_minor.toLong()
        HeroCard("${month.monthValue}월 수입", won(d.received_minor)) {
            HeroLine("${d.received_count}건", "지난달보다 ${signedWon(change)}")
        }
        if (d.recurring.isNotEmpty()) AppCard {
            CardHeader("정기 수입")
            d.recurring.forEach { r ->
                val waiting = r.state != "received"
                ListRow(
                    Icons.Outlined.Work, r.name,
                    "매월 ${r.due_on.takeLast(2).toInt()}일" + (r.account?.let { " · $it" } ?: "") + " · ${won(r.amount_minor)}",
                    modifier = if (waiting && month == now) Modifier.clickable { receiving = r } else Modifier,
                ) {
                    when (r.state) {
                        "received" -> Pill(r.state_label, Palette.PositiveBg, Palette.Positive)
                        "overdue" -> Pill(r.state_label, Palette.WarningBg, Palette.WarningText)
                        else -> Pill(r.state_label, Palette.Accent, Palette.Brand)
                    }
                }
            }
            if (month == now && d.recurring.any { it.state != "received" }) Note("받은 수입을 누르면 오늘 받은 것으로 바로 기록해요.")
        }
        AppCard {
            CardHeader("받은 수입")
            if (d.records.isEmpty()) EmptyLine("이 달에 받은 수입이 없어요.")
            d.records.forEach { r ->
                ListRow(
                    if (r.category == null) Icons.Outlined.Payments else categoryIcon(r.category),
                    r.payer.ifBlank { r.category ?: "수입" },
                    listOfNotNull(dayOf(r.received_at)?.let(::shortDate), r.category, r.account).joinToString(" · "),
                ) { Amount("+" + won(r.amount_minor), Palette.Positive) }
            }
        }
        Note("정기 수입 등록과 수입 취소는 PC 웹에서 할 수 있어요.")
    }

    receiving?.let { r ->
        ReceiveDialog(r, month, onDismiss = { receiving = null }, onDone = { receiving = null; loader.reload() })
    }
}

@Composable
private fun ReceiveDialog(r: Income.Recurring, month: YearMonth, onDismiss: () -> Unit, onDone: () -> Unit) {
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val requestId = remember { UUID.randomUUID().toString() }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("${r.name} 받았어요", fontWeight = FontWeight.Bold) },
        text = { Text((error?.let { "$it\n\n" } ?: "") + "${wonText(r.amount_minor.toLong())}을 오늘 받은 것으로 기록할까요?" + (r.account?.let { "\n입금 계좌: $it" } ?: "")) },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                busy = true; error = null
                scope.launch {
                    try {
                        AssetApp.instance.api.recordIncome(
                            requestId, r.category_id, r.account_id, r.amount_minor.toLong(), OffsetDateTime.now().toString(), r.name,
                            recurringId = r.id, recurringMonth = month.toString(),
                        )
                        onDone()
                    } catch (e: Exception) { error = errorText(e) } finally { busy = false }
                }
            }) { Text(if (busy) "기록하는 중" else "기록", color = Palette.Brand, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text("취소", color = Palette.Text2) } },
    )
}

/** The Seoul calendar day (YYYY-MM-DD) of an ISO timestamp. */
fun dayOf(iso: String): String? = runCatching {
    OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.of("Asia/Seoul")).toLocalDate().toString()
}.getOrNull()
