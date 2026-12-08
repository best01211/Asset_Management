package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.EmptyLine
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.MonthSwitcher
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.categoryIcon
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.shortDate
import com.assetmanagement.app.ui.won
import java.time.YearMonth
import java.time.ZoneId

@Composable
fun RecurringScreen(onBack: () -> Unit) {
    var month by remember { mutableStateOf(YearMonth.now(ZoneId.of("Asia/Seoul"))) }
    val loader = rememberLoader(month) { AssetApp.instance.api.recurring(month.toString()) }

    DetailScreen("정기 결제", loader, onBack, trailing = { MonthSwitcher(month, { month = it }) }) { d ->
        AppCard {
            Row(verticalAlignment = Alignment.Top) {
                Column(Modifier.weight(1f)) {
                    Text("이번 달 남은 정기 결제", fontSize = 13.sp, color = Palette.Text2)
                    Text(won(d.remaining_minor), fontSize = 26.sp, fontWeight = FontWeight.Bold)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text("전체 ${won(d.expected_minor)}", fontSize = 12.sp, color = Palette.Text3)
                    Text("결제됨 ${won(d.paid_minor)}", fontSize = 12.sp, color = Palette.Text3)
                }
            }
            if (d.foreign_count > 0) Text("외화 결제 ${d.foreign_count}건은 합계에서 빠졌어요.", fontSize = 11.5.sp, color = Palette.Text3, modifier = Modifier.padding(top = 4.dp))
        }
        AppCard {
            if (d.payments.isEmpty()) EmptyLine("이 달에 예정된 정기 결제가 없어요.")
            d.payments.forEach { p ->
                ListRow(categoryIcon(p.name), p.name, listOfNotNull(shortDate(p.due_on), p.account).joinToString(" · ")) {
                    Column(horizontalAlignment = Alignment.End) {
                        Amount(if (p.currency == "KRW") won(p.amount_minor) else foreign(p.amount_minor, p.currency))
                        when (p.status) {
                            "completed" -> Pill("결제됨", Palette.PositiveBg, Palette.Positive)
                            "needs_review" -> Pill(p.status_label, Palette.WarningBg, Palette.WarningText)
                            "skipped" -> Pill(p.status_label)
                            else -> Pill(p.status_label, Palette.Accent, Palette.Brand)
                        }
                    }
                }
            }
        }
        Note("정기 결제 등록·수정과 거래 연결은 PC 웹에서 할 수 있어요.")
    }
}

/** "10.99 USD" from minor units. */
fun foreign(minor: String, currency: String): String = runCatching {
    java.math.BigDecimal(minor).movePointLeft(java.util.Currency.getInstance(currency).defaultFractionDigits).toPlainString() + " " + currency
}.getOrDefault("$minor $currency")
