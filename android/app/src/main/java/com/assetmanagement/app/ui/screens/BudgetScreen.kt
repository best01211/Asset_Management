package com.assetmanagement.app.ui.screens

import com.assetmanagement.app.ui.ThousandsTransformation
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.Budget
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.Bar
import com.assetmanagement.app.ui.CategoryArtwork
import com.assetmanagement.app.ui.Chip
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.Gap
import com.assetmanagement.app.ui.MonthSwitcher
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.PrimaryButton
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import com.assetmanagement.app.ui.wonText
import kotlinx.coroutines.launch
import java.time.YearMonth
import java.time.ZoneId

@Composable
fun BudgetScreen(onBack: () -> Unit) {
    val now = remember { YearMonth.now(ZoneId.of("Asia/Seoul")) }
    var month by remember { mutableStateOf(now) }
    val loader = rememberLoader(month) { AssetApp.instance.api.budget(month.toString()) }
    var editing by remember { mutableStateOf<Budget.Category?>(null) }

    DetailScreen("예산", loader, onBack, trailing = { MonthSwitcher(month, { month = it }) }) { b ->
        AppCard {
            Row(verticalAlignment = Alignment.Bottom) {
                Text("남은 예산", fontSize = 13.sp, color = Palette.Text2, modifier = Modifier.weight(1f))
                Text(b.total_minor?.let { "${won(it)} 중" } ?: "전체 예산 없음", fontSize = 12.sp, color = Palette.Text3)
            }
            Text(
                b.remaining_minor?.let(::won) ?: "—", fontSize = 28.sp, fontWeight = FontWeight.Bold,
                color = if ((b.remaining_minor?.toLongOrNull() ?: 0) < 0) Palette.Negative else Palette.Text,
            )
            Gap(6)
            Bar(((b.usage_percent ?: 0.0) / 100).toFloat(), if ((b.usage_percent ?: 0.0) > 100) Palette.Negative else Palette.Brand, height = 8)
            Gap(6)
            Text(
                listOfNotNull(b.usage_percent?.let { "${it.toInt()}% 사용" }, "쓴 돈 ${won(b.spent_minor)}",
                    if (b.scheduled_minor != "0") "정기 결제 ${won(b.scheduled_minor)} 남음" else null).joinToString(" · "),
                fontSize = 12.sp, color = Palette.Text3,
            )
        }
        AppCard {
            if (b.categories.isEmpty()) Note("카테고리가 없어요.")
            b.categories.forEach { c -> CategoryBudget(c) { editing = c } }
        }
        Note("쓴 돈은 확정 지출 기준이에요. 할부 원금과 수수료는 각 청구월의 전달에 반영하고, 구매월보다 이른 회차는 구매월에 합산해요. 대분류를 누르면 이번 달 예산 금액을 바꿀 수 있어요. 전체 예산과 여러 달 한꺼번에 나누기는 PC 웹에서 할 수 있어요.")
    }

    editing?.let { c ->
        BudgetSheet(month, c, onDismiss = { editing = null }, onSaved = { editing = null; loader.reload() })
    }
}

@Composable
private fun CategoryBudget(c: Budget.Category, onClick: () -> Unit) {
    val spent = c.spent_minor.toLong()
    val limit = c.budget_minor?.toLong()
    val color = when (c.status) { "over" -> Palette.Negative; "warning" -> Palette.Warning; else -> Palette.Brand }
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 9.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CategoryArtwork(c.name)
            Spacer(Modifier.width(8.dp))
            Text(c.name, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f),
                color = if (c.status == "over") Palette.Negative else Palette.Text)
            Text(won(spent), fontSize = 13.5.sp, fontWeight = FontWeight.Bold, color = if (c.status == "over") Palette.Negative else Palette.Text)
            Text(limit?.let { " / ${won(it)}" } ?: " / 예산 없음", fontSize = 12.5.sp, color = Palette.Text3)
        }
        Gap(5)
        if (limit != null) Bar(if (limit > 0) spent.toFloat() / limit else 1f, color)
        when {
            c.status == "over" && limit != null -> Text("${wonText(spent - limit)} 넘었어요", fontSize = 11.5.sp, color = Palette.Negative, modifier = Modifier.padding(top = 3.dp))
            c.status == "warning" && c.percent != null -> Text("${c.percent.toInt()}% 썼어요", fontSize = 11.5.sp, color = Palette.Warning, modifier = Modifier.padding(top = 3.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BudgetSheet(month: YearMonth, c: Budget.Category, onDismiss: () -> Unit, onSaved: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var amount by remember { mutableStateOf(c.budget_minor ?: "") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val current = amount.toLongOrNull() ?: 0

    fun save(value: Long?) {
        busy = true; error = null
        scope.launch {
            try { AssetApp.instance.api.saveBudget(month.toString(), c.id, value, c.version); onSaved() }
            catch (e: Exception) { error = errorText(e) } finally { busy = false }
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = Palette.Surface) {
        Column(Modifier.padding(horizontal = 20.dp).padding(bottom = 16.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("${c.name} · ${month.monthValue}월 예산", fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Text(
                "이번 달 ${wonText(c.spent_minor.toLong())} 썼어요" + (c.previous_minor?.let { " · 지난달 ${wonText(it.toLong())}" } ?: ""),
                fontSize = 13.sp, color = Palette.Text2,
            )
            OutlinedTextField(
                amount, { v -> amount = v.filter(Char::isDigit).trimStart('0').take(13) },
                prefix = { Text("₩") }, singleLine = true, placeholder = { Text("0") },
                textStyle = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Bold),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                visualTransformation = ThousandsTransformation,
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Brand),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                c.previous_minor?.takeIf { it != "0" }?.let { prev -> Chip("지난달만큼", false) { amount = prev } }
                Chip("+₩10,000", false) { amount = (current + 10_000).toString() }
                Chip("+₩50,000", false) { amount = (current + 50_000).toString() }
            }
            error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp) }
            PrimaryButton("저장", enabled = amount.isNotEmpty() && amount != c.budget_minor, loading = busy) { save(amount.toLong()) }
            if (c.budget_minor != null) TextButton(onClick = { save(null) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text("이 카테고리 예산 지우기", color = Palette.Text2)
            }
        }
    }
}
