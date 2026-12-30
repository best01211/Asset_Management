package com.assetmanagement.app.ui.screens

import com.assetmanagement.app.ui.ThousandsTransformation
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.Recommendations
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.Chip
import com.assetmanagement.app.ui.ErrorBox
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Loading
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.categoryIcon
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import kotlinx.coroutines.delay

private val cardColors = listOf(
    listOf(Color(0xFF2B4C9B), Color(0xFF5A7FD6)), listOf(Color(0xFFE0A300), Color(0xFFF5C842)),
    listOf(Color(0xFF444444), Color(0xFF888888)), listOf(Color(0xFF1F7A5C), Color(0xFF4DB38C)),
    listOf(Color(0xFFB2365A), Color(0xFFE0648A)),
)

@Composable
fun RecommendScreen(onWeb: (String, String) -> Unit) {
    var category by rememberSaveable { mutableStateOf<String?>(null) }
    var merchant by rememberSaveable { mutableStateOf("") }
    var amount by rememberSaveable { mutableStateOf("10000") }
    var asking by rememberSaveable { mutableStateOf(false) }
    val value = amount.toLongOrNull() ?: 0L
    val loader = rememberLoader(category, merchant.trim(), value) {
        delay(250) // wait for typing to settle
        AssetApp.instance.api.recommend(category, merchant.trim(), value)
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("어떤 카드로 낼까요?", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.padding(top = 14.dp))
        when (val state = loader.state) {
            Load.Loading -> Box(Modifier.height(300.dp)) { Loading() }
            is Load.Failed -> Box(Modifier.height(300.dp)) { ErrorBox(state.message, loader.reload) }
            is Load.Ok -> {
                val data = state.value
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Chip("자주 가는 곳", !asking) { asking = false }
                    Chip("결제 하나 확인", asking) { asking = true }
                }
                if (!asking) Places(data, onWeb)
                if (asking) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Chip("업종 무관", category == null) { category = null }
                    data.categories.take(8).forEach { c -> Chip(c.name, category == c.id, categoryIcon(c.name)) { category = c.id } }
                }
                Row(Modifier.fillMaxWidth().padding(horizontal = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("가게 이름", color = Palette.Text2, fontSize = 14.sp, modifier = Modifier.weight(1f))
                    Box(Modifier.width(180.dp), contentAlignment = Alignment.CenterEnd) {
                        if (merchant.isEmpty()) Text("예: 스타벅스", color = Palette.Text3, fontSize = 15.sp)
                        BasicTextField(
                            merchant, { merchant = it.take(60) }, singleLine = true,
                            textStyle = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End, color = Palette.Text),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Spacer(Modifier.width(4.dp))
                    Icon(Icons.Outlined.Edit, null, tint = Palette.Text3, modifier = Modifier.size(15.dp))
                }
                Row(Modifier.fillMaxWidth().padding(horizontal = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("결제 예정 금액", color = Palette.Text2, fontSize = 14.sp, modifier = Modifier.weight(1f))
                    Text("₩", fontWeight = FontWeight.SemiBold)
                    BasicTextField(
                        amount, { amount = it.filter(Char::isDigit).trimStart('0').take(10) }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        textStyle = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End, color = Palette.Text),
                        visualTransformation = ThousandsTransformation,
                        modifier = Modifier.width(110.dp),
                    )
                    Icon(Icons.Outlined.Edit, null, tint = Palette.Text3, modifier = Modifier.size(15.dp))
                }
                if (data.results.isEmpty()) {
                    AppCard {
                        Text(if (value == 0L) "금액을 입력해 주세요." else "등록된 카드가 없어요.", color = Palette.Text2)
                        Text("카드 약관은 웹의 카드 혜택에서 등록해요.", color = Palette.Brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = 6.dp).clickable { onWeb("/card-benefits", "카드 혜택") })
                    }
                }
                if (data.results.isNotEmpty() && data.results.all { it.reason == "no_terms" }) {
                    AppCard {
                        Text("카드 약관을 먼저 등록해 주세요", fontWeight = FontWeight.Bold)
                        Text("등록된 카드의 혜택을 아직 계산할 수 없어요.", color = Palette.Text2, fontSize = 13.sp)
                        Text("웹에서 약관 등록하기", color = Palette.Brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = 6.dp).clickable { onWeb("/card-benefits?tab=약관 관리", "카드 혜택") })
                    }
                }
                data.results.forEachIndexed { index, item -> CardResultRow(item, index, best = index == 0 && item.benefit_minor != "0") }
                }
                Text("등록한 약관과 이번 달 실적으로 계산해요. 발급은 권하지 않아요.", color = Palette.Text3, fontSize = 11.5.sp,
                    textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                Text("카드 혜택 자세히 보기", color = Palette.Brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().clickable { onWeb("/card-benefits", "카드 혜택") }.padding(4.dp))
            }
        }
    }
}

/** For each place the registered terms name, the card worth using there today and what is left of it this month. */
@Composable
private fun Places(data: Recommendations, onWeb: (String, String) -> Unit) {
    // Places without a visit in the last three months fold away, unless nothing was visited yet.
    val visited = data.places.filter { it.visits > 0 }
    val others = if (visited.isEmpty()) emptyList() else data.places.filter { it.visits == 0 }
    val rows = visited.ifEmpty { data.places } + listOfNotNull(data.rest)
    if (rows.isEmpty() && data.waiting.isEmpty()) {
        AppCard {
            Text("카드 약관을 먼저 등록해 주세요", fontWeight = FontWeight.Bold)
            Text("등록하면 가게마다 어떤 카드가 좋은지 알려 드려요.", color = Palette.Text2, fontSize = 13.sp)
            Text("웹에서 약관 등록하기", color = Palette.Brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(top = 6.dp).clickable { onWeb("/card-benefits?tab=약관 관리", "카드 혜택") })
        }
        return
    }
    if (rows.isNotEmpty()) AppCard { rows.forEachIndexed { index, row -> PlaceLine(row, first = index == 0) } }
    if (others.isNotEmpty()) FoldedPlaces("최근 3개월 동안 안 간 곳의 혜택 ${others.size}개", others)
    if (data.waiting.isNotEmpty()) FoldedPlaces("지금은 받을 수 없는 혜택 ${data.waiting.size}개", data.waiting, off = true)
}

@Composable
private fun FoldedPlaces(title: String, rows: List<Recommendations.PlaceRow>, off: Boolean = false) {
    var open by rememberSaveable(title) { mutableStateOf(false) }
    AppCard {
        Row(Modifier.fillMaxWidth().clickable { open = !open }.padding(vertical = 2.dp)) {
            Text(title, color = Palette.Text2, fontSize = 13.5.sp, modifier = Modifier.weight(1f))
            Text(if (open) "접기" else "보기", color = Palette.Brand, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        if (open) rows.forEach { PlaceLine(it, off = off) }
    }
}

@Composable
private fun PlaceLine(row: Recommendations.PlaceRow, first: Boolean = false, off: Boolean = false) {
    if (!first) Box(Modifier.fillMaxWidth().height(1.dp).background(Palette.Border))
    Row(Modifier.fillMaxWidth().padding(vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(row.title, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, color = if (off) Palette.Text2 else Palette.Text)
            if (row.names.isNotBlank()) Text(row.names, color = Palette.Text3, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(row.card_name, color = Palette.Text2, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 2.dp))
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
            if (row.condition.isNotBlank()) Text(row.condition, color = Palette.Text3, fontSize = 11.5.sp, textAlign = TextAlign.End)
            Text(row.how, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, textAlign = TextAlign.End, color = if (off) Palette.Text2 else Palette.Brand)
            Text(row.left, color = Palette.Text2, fontSize = 11.5.sp, textAlign = TextAlign.End)
        }
    }
}

@Composable
private fun CardResultRow(item: Recommendations.CardResult, index: Int, best: Boolean) {
    val benefit = item.benefit_minor.toLongOrNull() ?: 0L
    val pending = item.reason == "no_terms" || item.reason == "unknown_performance"
    Box {
        AppCard(
            modifier = if (best) Modifier.border(2.dp, Palette.Brand, RoundedCornerShape(18.dp)) else Modifier,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(52.dp, 34.dp).clip(RoundedCornerShape(6.dp)).background(Brush.linearGradient(cardColors[index % cardColors.size])))
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(item.card_name, fontWeight = FontWeight.Bold, fontSize = 14.5.sp)
                    Text(
                        if (item.reason == "eligible") listOfNotNull(item.rule, item.how, item.times_text).filter { it.isNotBlank() }.joinToString(" · ")
                        else if (item.reason == "min_purchase" && item.min_purchase_minor != null) "${item.rule} · ${won(item.min_purchase_minor)} 이상 결제해야 해요"
                        else item.reason_text + (item.gap_minor?.toLongOrNull()?.takeIf { it > 0 }?.let { " · 실적 ${won(it)} 부족" } ?: ""),
                        color = Palette.Text2, fontSize = 12.sp,
                    )
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(if (pending) "—" else won(benefit), fontWeight = FontWeight.Bold, fontSize = 16.sp, color = if (benefit > 0) Palette.Brand else Palette.Text2)
                    Text(if (pending) "산정 보류" else if (benefit > 0) "혜택 예상" else "혜택 없음", color = Palette.Text3, fontSize = 11.5.sp)
                }
            }
            item.remaining_minor?.toLongOrNull()?.let { left ->
                Text("이번 달 남은 혜택 한도 ${won(left)}", color = Palette.Text2, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
            }
        }
        if (best) {
            Text("추천", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.offset(x = 14.dp, y = (-9).dp).clip(RoundedCornerShape(99.dp)).background(Palette.Brand)
                    .padding(horizontal = 8.dp, vertical = 2.dp))
        }
    }
}
