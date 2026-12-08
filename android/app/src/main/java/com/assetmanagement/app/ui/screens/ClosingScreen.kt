package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.Bar
import com.assetmanagement.app.ui.CardHeader
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.EmptyLine
import com.assetmanagement.app.ui.Gap
import com.assetmanagement.app.ui.MonthSwitcher
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.signedWon
import com.assetmanagement.app.ui.won
import java.time.YearMonth
import java.time.ZoneId

@Composable
fun ClosingScreen(onBack: () -> Unit) {
    val now = remember { YearMonth.now(ZoneId.of("Asia/Seoul")) }
    // The closing screen opens on last month, the most recent finished month.
    var month by remember { mutableStateOf(now.minusMonths(1)) }
    val loader = rememberLoader(month) { AssetApp.instance.api.closing(month.toString()) }

    DetailScreen("결산", loader, onBack, trailing = { MonthSwitcher(month, { month = it }, max = now) }) { d ->
        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${month.year}년 ${month.monthValue}월", fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                if (d.confirmed) Pill("확정됨", Palette.PositiveBg, Palette.Positive) else Pill("최신 거래 기준")
            }
            Gap(10)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Figure("지출", won(d.spending_minor), d.spending_change_minor?.let { "지난달보다 ${signedWon(it.toLong())}" },
                    d.spending_change_minor?.toLong()?.let { if (it > 0) Palette.Negative else Palette.Positive })
                Figure("수입", won(d.income_minor), d.income_change_minor?.let { "지난달보다 ${signedWon(it.toLong())}" })
            }
            Gap(12)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Figure("순자산", d.net_minor?.let(::won) ?: "확인 불가", d.net_change_minor?.let { "지난달보다 ${signedWon(it.toLong())}" },
                    d.net_change_minor?.toLong()?.let { if (it < 0) Palette.Negative else Palette.Positive })
                Figure("저축률", d.savings_rate?.let { "%.1f%%".format(it) } ?: "—", "수입 대비")
            }
            if (d.unknown_balance_count > 0) Note("잔액을 모르는 계좌 ${d.unknown_balance_count}개는 순자산에서 빠졌어요.")
        }
        AppCard {
            CardHeader("많이 쓴 곳")
            if (d.categories.isEmpty()) EmptyLine("이 달 지출이 없어요.")
            val top = d.categories.firstOrNull()?.amount_minor?.toLongOrNull() ?: 1
            d.categories.forEach { c ->
                val amount = c.amount_minor.toLong()
                Column(Modifier.padding(vertical = 6.dp)) {
                    Row {
                        Text(c.name, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        Text(won(amount), fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    }
                    Gap(4)
                    Bar(if (top > 0) amount.toFloat() / top else 0f)
                }
            }
        }
        Note("결산 확정과 보고서 파일(CSV·엑셀·PDF) 받기는 PC 웹에서 할 수 있어요.")
    }
}

@Composable
private fun RowScope.Figure(label: String, value: String, sub: String?, subColor: Color? = null) {
    Column(Modifier.weight(1f)) {
        Text(label, fontSize = 12.sp, color = Palette.Text3)
        Text(value, fontSize = 17.sp, fontWeight = FontWeight.Bold)
        if (sub != null) Text(sub, fontSize = 11.sp, color = subColor ?: Palette.Text3)
    }
}
