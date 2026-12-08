package com.assetmanagement.app.ui

import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.YearMonth

/** A screen opened from 전체: back arrow, title and an optional action on the right. */
@Composable
fun DetailTopBar(title: String, onBack: () -> Unit, action: String? = null, onAction: () -> Unit = {}, trailing: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "뒤로") }
        Text(title, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        trailing()
        if (action != null) Text(action, color = Palette.Brand, fontSize = 13.5.sp, fontWeight = FontWeight.Bold,
            modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onAction).padding(6.dp))
    }
}

/** Top bar plus a pull-to-refresh, scrolling column of cards; loading and errors handled. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> DetailScreen(
    title: String,
    loader: Loader<T>,
    onBack: () -> Unit,
    action: String? = null,
    onAction: () -> Unit = {},
    trailing: @Composable RowScope.() -> Unit = {},
    content: @Composable ColumnScope.(T) -> Unit,
) {
    // Detail screens sit outside the tab bar, so they keep clear of the phone's navigation buttons themselves.
    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        DetailTopBar(title, onBack, action, onAction, trailing)
        when (val state = loader.state) {
            Load.Loading -> Loading()
            is Load.Failed -> ErrorBox(state.message, loader.reload)
            is Load.Ok -> PullToRefreshBox(isRefreshing = false, onRefresh = loader.reload, modifier = Modifier.fillMaxSize()) {
                Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) { content(state.value) }
            }
        }
    }
}

/** The purple summary card at the top of a screen. */
@Composable
fun HeroCard(label: String, amount: String, content: @Composable ColumnScope.() -> Unit = {}) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp))
            .background(Brush.linearGradient(listOf(Palette.Brand, Palette.BrandDeeper)))
            .padding(18.dp),
    ) {
        Text(label, color = Color.White.copy(alpha = 0.8f), fontSize = 12.5.sp)
        Text(amount, color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        content()
    }
}

@Composable
fun HeroLine(left: String, right: String = "") {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
        Text(left, color = Color.White.copy(alpha = 0.8f), fontSize = 12.sp, modifier = Modifier.weight(1f))
        Text(right, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** ‹ 12월 › */
@Composable
fun MonthSwitcher(month: YearMonth, onChange: (YearMonth) -> Unit, max: YearMonth? = null) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.ChevronLeft, "이전 달", modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { onChange(month.minusMonths(1)) }.padding(4.dp).size(20.dp))
        Text("${month.monthValue}월", fontSize = 14.sp, fontWeight = FontWeight.Bold)
        val next = month.plusMonths(1)
        val enabled = max == null || next <= max
        Icon(Icons.Outlined.ChevronRight, "다음 달", tint = if (enabled) Palette.Text else Palette.Border,
            modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled) { onChange(next) }.padding(4.dp).size(20.dp))
    }
}

/** A thin progress bar; [fraction] 0..1, clipped. */
@Composable
fun Bar(fraction: Float, color: Color = Palette.Brand, track: Color = Palette.SurfaceMuted, height: Int = 6) {
    Box(Modifier.fillMaxWidth().height(height.dp).clip(RoundedCornerShape(99.dp)).background(track)) {
        Box(Modifier.fillMaxHeight().fillMaxWidth(fraction.coerceIn(0f, 1f)).clip(RoundedCornerShape(99.dp)).background(color))
    }
}

/** A label on the left and an amount on the right, for small summaries. */
@Composable
fun AmountLine(label: String, amount: String, color: Color = Palette.Text, sub: String? = null) {
    Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, fontSize = 13.5.sp, color = Palette.Text2)
            if (sub != null) Text(sub, fontSize = 11.5.sp, color = Palette.Text3)
        }
        Text(amount, fontSize = 14.sp, fontWeight = FontWeight.Bold, color = color)
    }
}

@Composable
fun Note(text: String) = Text(text, fontSize = 12.sp, color = Palette.Text3, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))

@Composable
fun EmptyLine(text: String) = Text(text, fontSize = 13.sp, color = Palette.Text3, modifier = Modifier.padding(vertical = 10.dp))

/** "12/14" from 2026-12-14. */
fun shortDate(day: String): String = runCatching { "${day.substring(5, 7).toInt()}/${day.substring(8, 10).toInt()}" }.getOrDefault(day)

@Composable
fun Gap(height: Int = 4) = Spacer(Modifier.height(height.dp))

/** A card's title with a total on the right. */
@Composable
fun CardHeader(title: String, amount: String? = null, color: Color = Palette.Text) {
    Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        if (amount != null) Text(amount, fontSize = 13.5.sp, fontWeight = FontWeight.Bold, color = color)
    }
}

/** Shows a digits-only amount with thousands commas ("10000" → "10,000") while the stored text stays plain digits. */
object ThousandsTransformation : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val digits = text.text
        val out = digits.reversed().chunked(3).joinToString(",").reversed()
        val mapping = object : OffsetMapping {
            // A comma sits before digit i when a whole number of three-digit groups follows it.
            override fun originalToTransformed(offset: Int): Int =
                offset + (1 until offset.coerceAtMost(digits.length)).count { (digits.length - it) % 3 == 0 }
            override fun transformedToOriginal(offset: Int): Int = out.take(offset).count(Char::isDigit)
        }
        return TransformedText(AnnotatedString(out), mapping)
    }
}
