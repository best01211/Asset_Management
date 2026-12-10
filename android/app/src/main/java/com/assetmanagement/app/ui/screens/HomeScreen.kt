package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.outlined.Repeat
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.Home
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.ErrorBox
import com.assetmanagement.app.ui.IconTile
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Loading
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.SectionHeader
import com.assetmanagement.app.ui.categoryIcon
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import java.time.LocalDate
import java.time.temporal.ChronoUnit

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(onReview: () -> Unit, onWeb: (String, String) -> Unit, onPendingCount: (Int) -> Unit) {
    val loader = rememberLoader { AssetApp.instance.api.home() }
    when (val state = loader.state) {
        Load.Loading -> Loading()
        is Load.Failed -> ErrorBox(state.message, loader.reload)
        is Load.Ok -> {
            LaunchedEffect(state.value) { onPendingCount(state.value.review?.count ?: 0) }
            PullToRefreshBox(isRefreshing = false, onRefresh = loader.reload, modifier = Modifier.fillMaxSize()) {
                HomeContent(state.value, onReview, onWeb)
            }
        }
    }
}

@Composable
private fun HomeContent(home: Home, onReview: () -> Unit, onWeb: (String, String) -> Unit) {
    val context = LocalContext.current
    val capturing = NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
    val today = LocalDate.parse(home.today)
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("${today.monthValue}월", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
            if (capturing) Pill("알림 수집 중", Palette.PositiveBg, Palette.Positive, Icons.Outlined.NotificationsActive)
            else Pill("알림 수집 꺼짐", Palette.WarningBg, Palette.Warning, Icons.Outlined.NotificationsOff)
            IconButton(onClick = { onWeb("/assistant", "AI 금융 비서") }) {
                Icon(Icons.Outlined.SmartToy, "AI 금융 비서", tint = Palette.Text2)
            }
        }

        SpendingHero(home, today)

        val review = home.review
        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconTile(Icons.Outlined.Inbox, Palette.Accent, Palette.Brand, size = 40)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(if (review == null) "승인 대기 확인 불가" else "승인 대기 ${review.count}건", fontSize = 15.sp, fontWeight = FontWeight.Bold)
                    Text(
                        when {
                            review == null -> "잠시 후 다시 확인해 주세요"
                            review.count == 0 -> "모두 승인했어요"
                            review.duplicate_count > 0 -> "${won(review.won_minor)} · 중복 의심 ${review.duplicate_count}건"
                            else -> "${won(review.won_minor)} · 알림에서 모은 거래"
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (review != null && review.count > 0) {
                    Button(
                        onClick = onReview, shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Palette.Brand),
                    ) { Text("검토", fontWeight = FontWeight.Bold) }
                }
            }
        }

        if ((home.recovery_count ?: 0) > 0) {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Palette.WarningBg)
                    .clickable { onWeb("/notification-recovery?mode=connected", "알림 복구") }.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.WarningAmber, null, tint = Palette.WarningText, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(8.dp))
                Text("읽지 못한 알림 ${home.recovery_count}건", color = Palette.WarningText, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Text("확인", color = Palette.WarningText, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }
        }

        AppCard {
            SectionHeader("다가오는 정기 결제", "전체") { onWeb("/recurring-payments", "정기 결제") }
            val upcoming = home.recurring
            when {
                upcoming == null -> Text("정기 결제를 불러오지 못했어요.", style = MaterialTheme.typography.bodySmall)
                upcoming.isEmpty() -> Text("이번 달 남은 정기 결제가 없어요.", style = MaterialTheme.typography.bodySmall)
                else -> upcoming.forEach { item ->
                    val days = ChronoUnit.DAYS.between(today, LocalDate.parse(item.due_on))
                    val due = LocalDate.parse(item.due_on)
                    ListRow(Icons.Outlined.Repeat, item.name, "${due.monthValue}월 ${due.dayOfMonth}일 · " +
                        if (days == 0L) "오늘" else "${days}일 남음") {
                        Text(if (item.currency == "KRW") won(item.amount_minor) else "${item.amount_minor} ${item.currency}",
                            fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    }
                }
            }
        }

        AppCard {
            SectionHeader("최근 거래", "더보기") { onWeb("/transactions", "거래 내역") }
            val recent = home.recent
            when {
                recent == null -> Text("거래를 불러오지 못했어요.", style = MaterialTheme.typography.bodySmall)
                recent.isEmpty() -> Text("이번 달 확정 거래가 아직 없어요.", style = MaterialTheme.typography.bodySmall)
                else -> recent.forEach { row -> RecentRow(row, today) }
            }
        }
    }
}

@Composable
private fun SpendingHero(home: Home, today: LocalDate) {
    val spent = home.spent_minor?.toLongOrNull()
    val budget = home.budget_minor?.toLongOrNull()
    val ratio = if (spent != null && budget != null && budget > 0) (spent.toFloat() / budget).coerceIn(0f, 1f) else 0f
    val daysLeft = today.lengthOfMonth() - today.dayOfMonth + 1
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp))
            .background(Brush.linearGradient(listOf(Palette.Brand, Palette.BrandDeep, Palette.BrandDeeper)))
            .padding(18.dp),
    ) {
        Text("이번 달 지출", color = Color.White.copy(alpha = .8f), fontSize = 13.sp)
        Text(spent?.let(::won) ?: "확인 불가", color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(top = 2.dp))
        Text("확정 지출 기준 · 할부는 이번 달에 쓴 회차만 반영", color = Color.White.copy(alpha = .75f), fontSize = 11.5.sp,
            modifier = Modifier.padding(bottom = 12.dp))
        if (budget != null && spent != null) {
            Box(Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(99.dp)).background(Color.White.copy(alpha = .22f))) {
                Box(Modifier.fillMaxWidth(ratio).fillMaxHeight().clip(RoundedCornerShape(99.dp)).background(Color.White))
            }
            val left = budget - spent
            Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                Text("예산 ${won(budget)}의 ${(spent * 100 / maxOf(budget, 1))}%", color = Color.White.copy(alpha = .9f), fontSize = 12.5.sp, modifier = Modifier.weight(1f))
                Text(if (left >= 0) "남음 ${won(left)}" else "초과 ${won(-left)}", color = Color.White.copy(alpha = .9f), fontSize = 12.5.sp)
            }
            Text(
                buildAnnotatedString {
                    if (left > 0) {
                        append("남은 ${daysLeft}일 동안 하루 ")
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(won(left / daysLeft)) }
                        append(" 이하로 쓰면 예산 안이에요")
                    } else append("이번 달 예산을 모두 썼어요")
                },
                color = Color.White, fontSize = 12.5.sp,
                modifier = Modifier.padding(top = 12.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp))
                    .background(Color.White.copy(alpha = .13f)).padding(horizontal = 10.dp, vertical = 8.dp),
            )
        } else {
            Text("월 예산을 정하면 남은 금액을 보여 드려요.", color = Color.White.copy(alpha = .9f), fontSize = 12.5.sp)
        }
    }
}

private val outflow = setOf("purchase_credit", "purchase_debit", "purchase_cash", "transfer_fee", "loan_repayment", "loan_interest", "income_reversal")

@Composable
private fun RecentRow(row: Home.Recent, today: LocalDate) {
    val date = LocalDate.parse(row.date.take(10))
    val day = when (ChronoUnit.DAYS.between(date, today)) { 0L -> "오늘"; 1L -> "어제"; else -> "${date.monthValue}/${date.dayOfMonth}" }
    val sign = when { row.kind == "income" || row.kind == "purchase_refund" -> "+"; row.kind in outflow -> "-"; else -> "" }
    ListRow(categoryIcon(row.category), row.name, listOfNotNull(day, row.category, row.payment).joinToString(" · ")) {
        Text(sign + won(row.amount_minor), fontWeight = FontWeight.Bold, fontSize = 14.sp,
            color = if (sign == "+") Palette.Positive else Palette.Text)
    }
}
