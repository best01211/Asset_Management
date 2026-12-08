package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.CardHeader
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.EmptyLine
import com.assetmanagement.app.ui.HeroCard
import com.assetmanagement.app.ui.HeroLine
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.signedWon
import com.assetmanagement.app.ui.won
import kotlinx.coroutines.launch

private fun gainColor(v: Long?) = when { v == null || v == 0L -> Palette.Text3; v > 0 -> Palette.Gain; else -> Palette.Loss }
private fun percent(p: Double) = (if (p > 0) "+" else "") + "%.1f%%".format(p)

@Composable
fun InvestmentsScreen(onBack: () -> Unit) {
    val loader = rememberLoader { AssetApp.instance.api.investments() }
    var refreshing by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    DetailScreen("투자", loader, onBack, trailing = {
        Row(
            Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = !refreshing) {
                refreshing = true; message = null
                scope.launch {
                    try { AssetApp.instance.api.refreshPrices(); loader.reload() } catch (e: Exception) { message = errorText(e) } finally { refreshing = false }
                }
            }.padding(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (refreshing) CircularProgressIndicator(color = Palette.Brand, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
            else Icon(Icons.Outlined.Refresh, null, tint = Palette.Brand, modifier = Modifier.size(16.dp))
            Text(" 시세", color = Palette.Brand, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
        }
    }) { d ->
        val gain = d.gain_minor?.toLong()
        HeroCard("평가액", d.value_minor?.let(::won) ?: "산정 보류") {
            HeroLine(
                "원금 ${d.cost_minor?.let(::won) ?: "—"}",
                if (gain == null) "" else signedWon(gain) + (d.gain_percent?.let { " (${percent(it)})" } ?: ""),
            )
        }
        message?.let { Note(it) }
        if (d.value_minor == null) Note("시세나 환율이 없는 종목이 있어 평가액을 합산하지 않았어요. 시세를 새로 받아 보세요.")
        AppCard {
            CardHeader("보유 종목", d.quotes_at?.let { seoulStamp(it) + " 기준" }, Palette.Text3)
            if (d.holdings.isEmpty()) EmptyLine("보유 종목이 없어요.")
            d.holdings.forEach { h ->
                val g = h.gain_minor?.toLong()
                ListRow(
                    null, h.name, "${h.quantity}주" + (h.cost_minor?.let { " · ${won(it)}" } ?: ""),
                    leading = { Ticker(h.symbol) },
                ) {
                    Column(horizontalAlignment = Alignment.End) {
                        Text(h.gain_percent?.let(::percent) ?: "—", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = gainColor(g))
                        Text(h.value_minor?.let(::won) ?: "시세 없음", fontSize = 12.sp, color = Palette.Text2)
                        if (g != null) Text(signedWon(g), fontSize = 11.5.sp, color = gainColor(g))
                    }
                }
            }
            d.cash_minor?.takeIf { it != "0" }?.let { cash ->
                ListRow(Icons.Outlined.Payments, "예수금·외화", null) { Amount(won(cash)) }
            }
        }
        AppCard {
            ListRow(Icons.Outlined.Payments, "올해 배당", "${d.dividends_count}건") { Amount(d.dividends_year_minor?.let(::won) ?: "—") }
        }
        Note("수익은 빨강, 손실은 파랑으로 보여요. 매수·매도 기록은 PC 웹에서 할 수 있어요.")
    }
}

@Composable
private fun Ticker(symbol: String) {
    val label = symbol.substringBefore('.').take(5).ifEmpty { "₩" }
    Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(Palette.SurfaceMuted), contentAlignment = Alignment.Center) {
        Text(label, fontSize = if (label.length > 4) 9.sp else 11.sp, fontWeight = FontWeight.Bold, color = Palette.Text2, maxLines = 1, overflow = TextOverflow.Clip)
    }
}
