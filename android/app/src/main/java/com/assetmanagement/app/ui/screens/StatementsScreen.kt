package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.ShoppingBag
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.Option
import com.assetmanagement.app.data.Statements
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.AmountLine
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.CardHeader
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.EmptyLine
import com.assetmanagement.app.ui.Gap
import com.assetmanagement.app.ui.IconTile
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.MonthSwitcher
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.shortDate
import com.assetmanagement.app.ui.won
import com.assetmanagement.app.ui.wonText
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.util.UUID

@Composable
fun StatementsScreen(onBack: () -> Unit) {
    var month by remember { mutableStateOf(YearMonth.now(ZoneId.of("Asia/Seoul"))) }
    val loader = rememberLoader(month) { AssetApp.instance.api.statements(month.toString()) }
    var paying by remember { mutableStateOf<Statements.Statement?>(null) }
    val accounts = (loader.state as? Load.Ok)?.value?.accounts.orEmpty()

    DetailScreen("카드 명세서", loader, onBack, trailing = { MonthSwitcher(month, { month = it }) }) { d ->
        if (d.statements.isEmpty()) AppCard { EmptyLine("${month.monthValue}월에 받은 카드 명세서가 없어요.") }
        d.statements.forEach { s -> StatementCard(s) { paying = s } }
        AppCard {
            CardHeader("할부", d.installments.mapNotNull { it.amount_minor?.toLongOrNull() }.sum().takeIf { it > 0 }?.let { "이번 달 ${won(it)}" })
            if (d.installments.isEmpty()) EmptyLine("이번 달 청구되는 할부가 없어요.")
            d.installments.forEach { i ->
                ListRow(Icons.Outlined.ShoppingBag, i.merchant, "${i.card} · ${i.number}/${i.count}회차") {
                    Amount(i.amount_minor?.let(::won) ?: "확인 필요")
                }
            }
        }
        Note("명세서 파일 가져오기와 할부 조건 입력은 PC 웹에서 할 수 있어요.")
    }

    paying?.let { s ->
        PayDialog(s, accounts, onDismiss = { paying = null }, onDone = { paying = null; loader.reload() })
    }
}

@Composable
private fun StatementCard(s: Statements.Statement, onPay: () -> Unit) {
    val remaining = s.remaining_minor.toLong()
    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Outlined.CreditCard, Palette.Accent, Palette.Brand)
            androidx.compose.foundation.layout.Spacer(Modifier.width(11.dp))
            Column(Modifier.weight(1f)) {
                Text(s.card, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                Text("${shortDate(s.due)} 납부 · ${shortDate(s.start)}~${shortDate(s.end)} 사용", fontSize = 12.sp, color = Palette.Text3)
            }
            if (s.stage == "confirmed") Pill(s.stage_label, Palette.PositiveBg, Palette.Positive) else Pill(s.stage_label, Palette.WarningBg, Palette.WarningText)
        }
        Gap(10)
        AmountLine("청구 금액", won(s.billed_minor))
        s.benefit_minor?.let { AmountLine("받은 혜택", "-" + won(it), Palette.Positive) }
        AmountLine("납부", s.status_label, if (s.status_label == "미납 확인 필요") Palette.Negative else Palette.Text2)
        if (s.stage == "confirmed" && remaining > 0) {
            Gap(8)
            Button(onClick = onPay, modifier = Modifier.fillMaxWidth().height(42.dp), shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Palette.Accent, contentColor = Palette.Brand)) {
                Text("납부했어요 · ${won(remaining)}", fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun PayDialog(s: Statements.Statement, accounts: List<Option>, onDismiss: () -> Unit, onDone: () -> Unit) {
    var bank by remember { mutableStateOf(accounts.firstOrNull { it.id == s.bank_id }?.id ?: accounts.firstOrNull()?.id) }
    var picking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val requestId = remember { UUID.randomUUID().toString() }
    val scope = rememberCoroutineScope()

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("${s.card} 납부", fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("${wonText(s.remaining_minor.toLong())}을 오늘 낸 것으로 기록해요.")
                Column(Modifier.fillMaxWidth().clickable { picking = true }.padding(vertical = 4.dp)) {
                    Text("출금 계좌", fontSize = 12.sp, color = Palette.Text3)
                    Text(accounts.firstOrNull { it.id == bank }?.name ?: "계좌 고르기", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
                error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp) }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && bank != null, onClick = {
                busy = true; error = null
                scope.launch {
                    try {
                        AssetApp.instance.api.payStatement(requestId, s.id, bank!!, s.remaining_minor, LocalDate.now(ZoneId.of("Asia/Seoul")).toString())
                        onDone()
                    } catch (e: Exception) { error = errorText(e) } finally { busy = false }
                }
            }) { Text(if (busy) "기록하는 중" else "기록", color = Palette.Brand, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text("취소", color = Palette.Text2) } },
    )
    if (picking) PickDialog("출금 계좌", accounts.map { it.id to it.name }, onPick = { bank = it; picking = false }, onDismiss = { picking = false })
}
