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
import androidx.compose.material.icons.outlined.NotificationsNone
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
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.capture.CaptureBadge
import com.assetmanagement.app.capture.CaptureState
import com.assetmanagement.app.capture.Heartbeat
import com.assetmanagement.app.capture.captureBadge
import com.assetmanagement.app.capture.rememberCaptureState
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
fun HomeScreen(onReview: () -> Unit, onWeb: (String, String) -> Unit, onCapture: () -> Unit, onPendingCount: (Int) -> Unit) {
    val loader = rememberLoader {
        val api = AssetApp.instance.api
        val home = api.home()
        val budget = runCatching { api.budget(home.month) }.getOrNull()
        home.copy(
            spent_minor = budget?.spent_minor ?: home.spent_minor,
            budget_minor = budget?.total_minor ?: home.budget_minor,
            scheduled_minor = budget?.scheduled_minor,
        )
    }
    when (val state = loader.state) {
        Load.Loading -> Loading()
        is Load.Failed -> ErrorBox(state.message, loader.reload)
        is Load.Ok -> {
            LaunchedEffect(state.value) { onPendingCount(state.value.review?.count ?: 0) }
            PullToRefreshBox(isRefreshing = false, onRefresh = loader.reload, modifier = Modifier.fillMaxSize()) {
                HomeContent(state.value, onReview, onWeb, onCapture)
            }
        }
    }
}

@Composable
private fun HomeContent(home: Home, onReview: () -> Unit, onWeb: (String, String) -> Unit, onCapture: () -> Unit) {
    val capture = rememberCaptureState()
    val server by Heartbeat.status.collectAsStateWithLifecycle()
    val slept by Heartbeat.slept.collectAsStateWithLifecycle()
    val today = LocalDate.parse(home.today)
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("${today.monthValue}월", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
            when (captureBadge(capture, server?.status)) {
                CaptureBadge.COLLECTING -> Pill("알림 수집 중", Palette.PositiveBg, Palette.Positive, Icons.Outlined.NotificationsActive)
                CaptureBadge.CONNECTING -> Pill("알림 연결 확인 중", icon = Icons.Outlined.NotificationsActive)
                // A day without payment notifications may only be a day without payments, so it is not a warning.
                CaptureBadge.QUIET -> Pill("알림 24시간 없음", icon = Icons.Outlined.NotificationsNone)
                CaptureBadge.LOST -> Pill("알림 수집 끊김", Palette.WarningBg, Palette.Warning, Icons.Outlined.NotificationsOff)
                CaptureBadge.OFF -> Pill("알림 수집 꺼짐", Palette.WarningBg, Palette.Warning, Icons.Outlined.NotificationsOff)
            }
            IconButton(onClick = { onWeb("/assistant", "AI 금융 비서") }) {
                Icon(Icons.Outlined.SmartToy, "AI 금융 비서", tint = Palette.Text2)
            }
        }

        when {
            capture == CaptureState.OFF -> WarningRow("결제 알림 권한이 꺼져 있어요", onCapture)
            capture == CaptureState.LOST -> WarningRow("결제 알림을 받지 못하고 있어요", onCapture)
            // The phone had stopped the app: payments meanwhile were missed, and battery settings are the fix.
            slept != null -> WarningRow("앱이 ${slept}시간 동안 멈춰 있었어요", onCapture)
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

        if ((home.recovery_count ?: 0) > 0) WarningRow("읽지 못한 알림 ${home.recovery_count}건") {
            onWeb("/notification-recovery?mode=connected", "알림 복구")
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
private fun WarningRow(text: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Palette.WarningBg)
            .clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.WarningAmber, null, tint = Palette.WarningText, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(8.dp))
        Text(text, color = Palette.WarningText, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Text("확인", color = Palette.WarningText, fontSize = 13.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun SpendingHero(home: Home, today: LocalDate) {
    val spent = home.spent_minor?.toLongOrNull()
    val budget = home.budget_minor?.toLongOrNull()
    val scheduled = home.scheduled_minor?.toLongOrNull()
    val left = if (budget != null && spent != null && scheduled != null) budget - spent - scheduled else null
    val daysLeft = today.lengthOfMonth() - today.dayOfMonth + 1
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp))
            .background(Brush.linearGradient(listOf(Palette.Brand, Palette.BrandDeep, Palette.BrandDeeper)))
            .padding(18.dp),
    ) {
        Text("이번 달 남은 가용 금액", color = Color.White.copy(alpha = .8f), fontSize = 13.sp)
        Text(left?.let { if (it >= 0) won(it) else "초과 " + won(-it) } ?: "확인 불가",
            color = Color.White, fontSize = 32.sp, fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(top = 2.dp))
        Text("월 예산 ${budget?.let(::won) ?: "미설정"}",
            color = Color.White.copy(alpha = .75f), fontSize = 11.5.sp,
            modifier = Modifier.padding(bottom = 12.dp))
        if (left != null && budget != null && spent != null && scheduled != null) {
            val spentPart = spent.coerceAtLeast(0)
            val scheduledPart = scheduled.coerceAtLeast(0)
            val availablePart = left.coerceAtLeast(0)
            val scale = maxOf(budget, spentPart + scheduledPart, 1L).toFloat()
            Row(Modifier.fillMaxWidth().height(12.dp).clip(RoundedCornerShape(99.dp))) {
                if (spentPart > 0) Box(Modifier.weight(spentPart / scale).fillMaxHeight().background(Color.White))
                if (scheduledPart > 0) Box(Modifier.weight(scheduledPart / scale).fillMaxHeight().background(Color(0xFFFFC878)))
                if (availablePart > 0) Box(Modifier.weight(availablePart / scale).fillMaxHeight().background(Color.White.copy(alpha = .28f)))
            }
            Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                BudgetLegend("지출", spent, Color.White, Modifier.weight(1f))
                BudgetLegend("정기결제", scheduled, Color(0xFFFFC878), Modifier.weight(1f))
                BudgetLegend("가용", availablePart, Color.White.copy(alpha = .5f), Modifier.weight(1f))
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

@Composable
private fun BudgetLegend(label: String, amount: Long, color: Color, modifier: Modifier = Modifier) {
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(7.dp).clip(RoundedCornerShape(99.dp)).background(color))
            Spacer(Modifier.width(5.dp))
            Text(label, color = Color.White.copy(alpha = .85f), fontSize = 11.sp)
        }
        Text(won(amount), color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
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
