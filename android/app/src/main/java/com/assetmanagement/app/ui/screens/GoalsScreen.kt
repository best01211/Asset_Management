package com.assetmanagement.app.ui.screens

import com.assetmanagement.app.ui.ThousandsTransformation
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.Goals
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.Bar
import com.assetmanagement.app.ui.DetailScreen
import com.assetmanagement.app.ui.EmptyLine
import com.assetmanagement.app.ui.Gap
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Note
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import com.assetmanagement.app.ui.wonText
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

@Composable
fun GoalsScreen(onBack: () -> Unit) {
    val loader = rememberLoader { AssetApp.instance.api.goals() }
    var acting by remember { mutableStateOf<Pair<Goals.Goal, Boolean>?>(null) }
    val accounts = (loader.state as? Load.Ok)?.value?.accounts.orEmpty()

    DetailScreen("목표 저축", loader, onBack) { d ->
        if (d.goals.isEmpty()) AppCard { EmptyLine("아직 목표가 없어요. PC 웹에서 목표를 만들어 주세요.") }
        d.goals.forEach { g -> GoalCard(g, onSave = { acting = g to true }, onWithdraw = { acting = g to false }) }
        Note("새 목표 만들기와 목표 수정은 PC 웹에서 할 수 있어요.")
    }

    acting?.let { (goal, saving) ->
        ContributeDialog(goal, saving, accounts, onDismiss = { acting = null }, onDone = { acting = null; loader.reload() })
    }
}

@Composable
private fun GoalCard(g: Goals.Goal, onSave: () -> Unit, onWithdraw: () -> Unit) {
    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(g.name, fontSize = 15.5.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            when (g.state) {
                "on_track", "achieved" -> Pill(g.state_label, Palette.PositiveBg, Palette.Positive)
                "behind" -> Pill(g.state_label, Palette.WarningBg, Palette.WarningText)
                else -> Pill(g.state_label)
            }
        }
        Gap(6)
        Row(verticalAlignment = Alignment.Bottom) {
            Text(won(g.saved_minor), fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Text("목표 ${won(g.target_minor)}", fontSize = 12.5.sp, color = Palette.Text3)
        }
        Gap(6)
        Bar((g.percent / 100).toFloat(), if (g.state == "behind") Palette.Warning else Palette.Brand, height = 8)
        Gap(6)
        Text(
            listOfNotNull(
                "${g.percent.toInt()}%",
                g.target_date?.let { d -> "${d.take(4)}년 ${d.substring(5, 7).toInt()}월까지" },
                g.required_minor?.takeIf { it != "0" }?.let { "매달 ${wonText(it.toLong())} 필요" },
                g.projected?.takeIf { g.state == "behind" }?.let { "지금 속도면 ${it.take(4)}년 ${it.takeLast(2).toInt()}월 달성" },
                g.account,
            ).joinToString(" · "),
            fontSize = 12.sp, color = Palette.Text2,
        )
        if (g.status == "active") {
            Gap(10)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = onSave, modifier = Modifier.weight(1f).height(42.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Palette.Brand)) { Text("저축하기", fontWeight = FontWeight.Bold) }
                Button(onClick = onWithdraw, modifier = Modifier.weight(1f).height(42.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Palette.Accent, contentColor = Palette.Brand)) { Text("꺼내기", fontWeight = FontWeight.Bold) }
            }
        }
    }
}

@Composable
private fun ContributeDialog(
    goal: Goals.Goal, saving: Boolean, accounts: List<com.assetmanagement.app.data.Option>, onDismiss: () -> Unit, onDone: () -> Unit,
) {
    var amount by remember { mutableStateOf("") }
    // The other side of the transfer posted with it: where the money comes from (or goes back to). None = record only.
    val others = accounts.filter { it.id != goal.account_id }
    var other by remember { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val requestId = remember { UUID.randomUUID().toString() }
    val scope = rememberCoroutineScope()

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(goal.name + if (saving) " 저축하기" else " 꺼내기", fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    amount, { v -> amount = v.filter(Char::isDigit).trimStart('0').take(13) },
                    prefix = { Text("₩") }, singleLine = true, label = { Text(if (saving) "저축할 금액" else "꺼낼 금액") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    visualTransformation = ThousandsTransformation,
                    colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Brand), modifier = Modifier.fillMaxWidth(),
                )
                Column(Modifier.fillMaxWidth().clickable { picking = true }.padding(vertical = 4.dp)) {
                    Text(if (saving) "보내는 계좌" else "받는 계좌", fontSize = 12.sp, color = Palette.Text3)
                    Text(others.firstOrNull { it.id == other }?.name ?: "이체 없이 기록만", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
                if (!saving) Text("모은 금액 ${wonText(goal.saved_minor.toLong())}", fontSize = 12.sp, color = Palette.Text3)
                error?.let { Text(it, color = Palette.Negative, fontSize = 13.sp) }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && amount.isNotEmpty(), onClick = {
                busy = true; error = null
                val value = amount.toLong() * if (saving) 1 else -1
                scope.launch {
                    try {
                        AssetApp.instance.api.contribute(requestId, goal.id, value, LocalDate.now(ZoneId.of("Asia/Seoul")).toString(), other)
                        onDone()
                    } catch (e: Exception) { error = errorText(e) } finally { busy = false }
                }
            }) { Text(if (busy) "저장하는 중" else "저장", color = Palette.Brand, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text("취소", color = Palette.Text2) } },
    )
    if (picking) PickDialog(
        if (saving) "보내는 계좌" else "받는 계좌",
        listOf("" to "이체 없이 기록만") + others.map { it.id to it.name },
        onPick = { other = it.ifEmpty { null }; picking = false }, onDismiss = { picking = false },
    )
}
