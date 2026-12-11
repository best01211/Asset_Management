package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.R
import com.assetmanagement.app.data.ChatMessage
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.Bar
import com.assetmanagement.app.ui.Chip
import com.assetmanagement.app.ui.DetailTopBar
import com.assetmanagement.app.ui.ErrorBox
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Loading
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import java.util.UUID

private val suggestions = listOf("이번 달 카페에 얼마 썼어?", "예산이 얼마나 남았어?", "지난달보다 많이 쓴 곳은?", "목표까지 얼마나 남았어?")

@Composable
fun AssistantScreen(onBack: () -> Unit) {
    val loader = rememberLoader { AssetApp.instance.api.assistant() }
    val messages = remember { mutableStateListOf<ChatMessage>() }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmClear by remember { mutableStateOf(false) }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()

    LaunchedEffect(loader.state) {
        (loader.state as? Load.Ok)?.value?.let { messages.clear(); messages.addAll(it.messages) }
    }
    LaunchedEffect(messages.size, busy) { if (messages.isNotEmpty()) list.animateScrollToItem(messages.size - 1 + if (busy) 1 else 0) }

    fun ask(text: String) {
        val question = text.trim()
        if (question.isEmpty() || busy) return
        val requestId = UUID.randomUUID().toString()
        messages.add(ChatMessage("$requestId-q", "user", question))
        input = ""; busy = true; error = null
        scope.launch {
            try {
                val answer = AssetApp.instance.api.ask(requestId, question)
                messages.add(ChatMessage("$requestId-a", "assistant", answer.answer, answer.cards))
                if (!answer.saved) error = "답변은 받았지만 대화 기록에 저장하지 못했어요."
            } catch (e: Exception) {
                messages.removeAt(messages.lastIndex); input = question; error = errorText(e)
            } finally { busy = false }
        }
    }

    Column(Modifier.fillMaxSize().navigationBarsPadding().imePadding()) {
        DetailTopBar("AI 금융 비서", onBack, action = if (messages.isNotEmpty()) "새 대화" else null, onAction = { confirmClear = true })
        when (val state = loader.state) {
            Load.Loading -> Box(Modifier.weight(1f)) { Loading() }
            is Load.Failed -> Box(Modifier.weight(1f)) { ErrorBox(state.message, loader.reload) }
            is Load.Ok -> {
                LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (messages.isEmpty()) item {
                        Image(painterResource(R.drawable.brand_assistant), null, Modifier.size(104.dp))
                        Text("가계부 기록을 바탕으로 답해 드려요. 아래 질문을 눌러 시작해 보세요.", color = Palette.Text2, fontSize = 14.sp)
                    }
                    items(messages, key = { it.id }) { m -> Bubble(m) }
                    if (busy) item {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(color = Palette.Brand, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                            Text("  답변을 만드는 중", color = Palette.Text2, fontSize = 13.sp)
                        }
                    }
                }
                if (!state.value.configured) Text("AI 비서가 아직 설정되지 않았어요.", color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp))
                error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp)) }
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    suggestions.forEach { s -> Chip(s, false) { ask(s) } }
                }
                Row(Modifier.padding(start = 16.dp, end = 8.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        input, { input = it.take(500) }, placeholder = { Text("무엇이든 물어보세요") }, maxLines = 4,
                        shape = RoundedCornerShape(16.dp), colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Brand),
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = { ask(input) }, enabled = input.isNotBlank() && !busy) {
                        Icon(Icons.AutoMirrored.Outlined.Send, "보내기", tint = if (input.isNotBlank() && !busy) Palette.Brand else Palette.Text3)
                    }
                }
            }
        }
    }

    if (confirmClear) AlertDialog(
        onDismissRequest = { confirmClear = false },
        title = { Text("새 대화를 시작할까요?", fontWeight = FontWeight.Bold) },
        text = { Text("지금까지의 대화 기록이 지워져요.") },
        confirmButton = {
            TextButton(onClick = {
                confirmClear = false
                scope.launch {
                    try { AssetApp.instance.api.clearAssistant(); messages.clear() } catch (e: Exception) { error = errorText(e) }
                }
            }) { Text("지우기", color = Palette.Negative, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("취소", color = Palette.Brand) } },
    )
}

@Composable
private fun Bubble(m: ChatMessage) {
    val mine = m.role == "user"
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        Text(
            m.content,
            color = if (mine) Color.White else Palette.Text, fontSize = 14.5.sp,
            modifier = Modifier.widthIn(max = 300.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(if (mine) Palette.Brand else Palette.Surface)
                .then(if (mine) Modifier else Modifier.border(1.dp, Palette.Border, RoundedCornerShape(16.dp)))
                .padding(horizontal = 14.dp, vertical = 10.dp),
        )
        m.cards.forEach { NumberCard(it) }
    }
}

private fun JsonObject.text(key: String) = (this[key] as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull
private fun JsonObject.rows(key: String) = (this[key] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()

/** The number cards the assistant attaches: metrics, a list or progress bars. Amounts arrive as plain won digits. */
@Composable
private fun NumberCard(card: JsonObject) {
    Column(
        Modifier.padding(top = 6.dp).widthIn(max = 300.dp).fillMaxWidth()
            .clip(RoundedCornerShape(14.dp)).background(Palette.SurfaceMuted).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        card.text("title")?.let { Text(it, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
        when (card.text("kind")) {
            "metrics" -> card.rows("items").forEach { item ->
                Row {
                    Text(item.text("label").orEmpty(), fontSize = 13.sp, color = Palette.Text2, modifier = Modifier.weight(1f))
                    Text(won(item.text("amount").orEmpty()), fontSize = 13.sp, fontWeight = FontWeight.Bold,
                        color = when (item.text("tone")) { "positive" -> Palette.Positive; "negative" -> Palette.Negative; else -> Palette.Text })
                }
                item.text("note")?.let { Text(it, fontSize = 11.5.sp, color = Palette.Text3) }
            }
            "list" -> card.rows("rows").forEach { row ->
                Row {
                    Column(Modifier.weight(1f)) {
                        Text(row.text("label").orEmpty(), fontSize = 13.sp)
                        row.text("detail")?.takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 11.5.sp, color = Palette.Text3) }
                    }
                    Text((row.text("sign") ?: "") + won(row.text("amount").orEmpty()), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                }
            }
            "progress" -> card.rows("items").forEach { item ->
                val percent = (item["percent"] as? kotlinx.serialization.json.JsonPrimitive)?.doubleOrNull ?: 0.0
                Row {
                    Text(item.text("label").orEmpty(), fontSize = 13.sp, modifier = Modifier.weight(1f))
                    Text("${percent.toInt()}%", fontSize = 13.sp, fontWeight = FontWeight.Bold)
                }
                Bar((percent / 100).toFloat())
                item.text("detail")?.let { Text(it, fontSize = 11.5.sp, color = Palette.Text3) }
            }
        }
        card.text("note")?.let { Text(it, fontSize = 11.5.sp, color = Palette.Text3) }
    }
}

