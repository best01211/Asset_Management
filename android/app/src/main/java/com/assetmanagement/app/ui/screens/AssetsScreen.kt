package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountBalance
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.HomeWork
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.HeroCard
import com.assetmanagement.app.ui.HeroLine
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.CardHeader
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.shortDate
import com.assetmanagement.app.ui.won
import java.time.OffsetDateTime
import java.time.ZoneId

@Composable
fun AssetsScreen(onBack: () -> Unit, onTransfer: () -> Unit, onInvestments: () -> Unit) {
    val loader = rememberLoader { AssetApp.instance.api.assets() }
    DetailScreen("자산", loader, onBack, action = "이체 기록", onAction = onTransfer) { a ->
        HeroCard(if (a.net_minor == null) "순자산 (확인된 금액)" else "순자산", won(a.net_minor ?: a.known_net_minor)) {
            HeroLine("자산 ${won(a.assets_minor)}", "부채 ${won(a.liabilities_minor)}")
        }
        if (a.unknown.isNotEmpty()) Note("잔액을 모르는 항목은 빼고 계산했어요: " + a.unknown.joinToString(", "))

        AppCard {
            CardHeader("현금·계좌", won(a.cash_minor))
            if (a.accounts.isEmpty()) Note("등록된 계좌가 없어요.")
            a.accounts.forEach { account ->
                ListRow(
                    if ("현금" in account.name) Icons.Outlined.Payments else Icons.Outlined.AccountBalance,
                    account.name,
                    if (account.balance_minor == null) "시작 잔액을 PC 웹에서 입력해 주세요" else null,
                ) { Amount(account.balance_minor?.let(::won) ?: "모름") }
            }
        }

        AppCard {
            ListRow(
                Icons.Outlined.Insights, "투자 평가액",
                // No quote time and a zero value means nothing is held, not that a price is missing.
                a.investments_at?.let { seoulStamp(it) + " 시세" }
                    ?: if (a.investments_minor == "0") "보유 종목 없음" else "시세가 없는 종목이 있어요",
                modifier = Modifier.clickable(onClick = onInvestments),
            ) { Amount(a.investments_minor?.let(::won) ?: "산정 보류") }
        }

        AppCard {
            CardHeader("부채", won(a.liabilities_minor), Palette.Negative)
            if (a.debts.isEmpty()) Note("부채가 없어요.")
            a.debts.forEach { debt ->
                val loan = debt.kind == "loan"
                val sub = if (loan) listOfNotNull(
                    debt.annual_rate?.let { "연 $it%" },
                    debt.next_due?.let { "다음 상환 ${shortDate(it)}" + (debt.next_minor?.let { m -> " ${won(m)}" } ?: "") },
                ).joinToString(" · ").ifEmpty { null } else "카드 대금"
                ListRow(if (loan) Icons.Outlined.HomeWork else Icons.Outlined.CreditCard, debt.name, sub) {
                    Amount(debt.balance_minor?.let(::won) ?: "모름", Palette.Negative)
                }
            }
        }
        Note("대출 등록·상환 기록과 시작 잔액 입력은 PC 웹에서 할 수 있어요.")
    }
}

@Composable
fun Amount(text: String, color: androidx.compose.ui.graphics.Color = Palette.Text) =
    Text(text, fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = color)

/** "12/8 09:00" in Seoul time. */
fun seoulStamp(iso: String): String = runCatching {
    val t = OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.of("Asia/Seoul"))
    "${t.monthValue}/${t.dayOfMonth} %02d:%02d".format(t.hour, t.minute)
}.getOrDefault("")
