package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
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
import com.assetmanagement.app.data.BankMovement
import com.assetmanagement.app.data.BankMovements
import com.assetmanagement.app.data.MovementUnit
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.data.groupCategories
import com.assetmanagement.app.data.movementUnits
import com.assetmanagement.app.ui.AppCard
import com.assetmanagement.app.ui.ListRow
import com.assetmanagement.app.ui.Load
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.Pill
import com.assetmanagement.app.ui.rememberLoader
import com.assetmanagement.app.ui.won
import kotlinx.coroutines.launch
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val seoul = ZoneId.of("Asia/Seoul")
private val stamp = DateTimeFormatter.ofPattern("M/d HH:mm")
private fun time(iso: String) = runCatching { OffsetDateTime.parse(iso).atZoneSameInstant(seoul).format(stamp) }.getOrDefault("")

/** What the user is choosing for a row: an action first, then a category or the other account when it needs one. */
private sealed interface Step {
    data class Actions(val unit: MovementUnit) : Step
    data class Expense(val movement: BankMovement, val cardId: String? = null) : Step
    data class PaidCard(val movement: BankMovement) : Step
    data class Income(val movement: BankMovement) : Step
    data class OtherAccount(val movement: BankMovement) : Step
}

/**
 * Deposits and withdrawals read from bank app notifications, waiting for the user to say what each was.
 * A pair is one transfer between their accounts; a withdrawal can be an expense, a deposit income, or either a
 * transfer from or to an account whose app is not linked. Nothing is in the ledger until chosen here.
 */
@Composable
fun BankMovementsCard(data: BankMovements, onChanged: (String) -> Unit) {
    val units = movementUnits(data.movements)
    if (units.isEmpty()) return
    val api = AssetApp.instance.api
    val scope = rememberCoroutineScope()
    var step by remember { mutableStateOf<Step?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun run(done: String, call: suspend () -> Unit) {
        if (busy) return
        busy = true; error = null; step = null
        scope.launch {
            try { call(); onChanged(done) } catch (e: Exception) { error = errorText(e) }
            busy = false
        }
    }

    AppCard(padding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 10.dp)) {
        Text("입출금 확인 ${units.size}건", fontWeight = FontWeight.Bold, fontSize = 15.sp)
        Text(
            "은행 앱 알림으로 들어온 입금·출금이에요. 내 계좌끼리 같은 금액이 오간 건 이체 하나로 묶었어요.",
            fontSize = 12.sp, color = Palette.Text3, modifier = Modifier.padding(top = 2.dp, bottom = 4.dp),
        )
        error?.let { Text(it, color = Palette.Negative, fontSize = 12.5.sp) }
        units.forEachIndexed { index, unit ->
            if (index > 0) HorizontalDivider(color = Palette.Divider)
            val m = unit.main
            val title = when {
                unit.paired -> "${unit.outgoing!!.account_name} → ${unit.incoming!!.account_name}"
                else -> m.counterparty ?: if (m.direction == "out") "출금" else "입금"
            }
            val subtitle = when {
                unit.paired -> listOfNotNull("내 계좌 이체", time(m.occurred_at), unit.outgoing!!.counterparty).joinToString(" · ")
                else -> "${m.account_name} ${if (m.direction == "out") "출금" else "입금"} · ${time(m.occurred_at)}"
            }
            val suggestion = m.suggestion.takeUnless { unit.paired }
            ListRow(null, title, subtitle, modifier = Modifier.clickable(enabled = !busy) { step = Step.Actions(unit) }) {
                Text(
                    when { unit.paired -> ""; m.direction == "out" -> "-"; else -> "+" } + won(m.amount_minor),
                    fontWeight = FontWeight.Bold, fontSize = 14.sp,
                    color = if (!unit.paired && m.direction == "in") Palette.Positive else Palette.Text,
                )
            }
            Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                val duplicate = !unit.paired && m.card_purchase_id != null
                if (duplicate) Pill("체크카드 결제로 이미 들어온 출금 같아요", Palette.WarningBg, Palette.Warning)
                suggestion?.let {
                    Text(if (it.kind == "transit_bill") "교통카드 대금 같아요 · ${it.card_name}" else "카드 페이백 같아요",
                        fontSize = 12.sp, color = Palette.Text2, modifier = Modifier.weight(1f))
                }
                Row(if (suggestion == null) Modifier.weight(1f) else Modifier, horizontalArrangement = Arrangement.End) {
                    when {
                        unit.paired -> Action("이체로 기록") { run("이체로 기록했어요.") { api.resolveMovement(unit.outgoing!!, "transfer") } }
                        duplicate -> Action("무시") { run("겹친 출금을 뺐어요.") { api.resolveMovement(m, "dismiss") } }
                        suggestion != null -> {
                            val bill = suggestion.kind == "transit_bill"
                            Action(if (bill) "교통비로 기록" else "페이백으로 기록") {
                                run(if (bill) "${suggestion.card_name} 교통비로 기록했어요." else "페이백 수입으로 기록했어요.") {
                                    api.resolveMovement(m, suggestion.action, categoryId = suggestion.category_id, cardId = suggestion.card_id)
                                }
                            }
                        }
                        else -> Action("정하기") { step = Step.Actions(unit) }
                    }
                }
            }
        }
    }

    when (val s = step) {
        null -> {}
        is Step.Actions -> ActionDialog(s.unit, data, onDismiss = { step = null }, onStep = { step = it }, run = ::run)
        is Step.Expense -> ExpenseCategoryPick(onDismiss = { step = null }) { id ->
            run("지출로 기록했어요.") { api.resolveMovement(s.movement, "expense", categoryId = id, cardId = s.cardId) }
        }
        is Step.PaidCard -> PickDialog("결제한 카드", data.cards.filter { it.account_id == s.movement.account_id }.map { it.id to it.name },
            onPick = { id -> step = Step.Expense(s.movement, id) }, onDismiss = { step = null }, empty = "이 통장에 연결된 체크카드가 없어요.")
        is Step.Income -> PickDialog("수입 분류", data.income_categories.map { it.id to it.name },
            onPick = { id -> run("수입으로 기록했어요.") { api.resolveMovement(s.movement, "income", categoryId = id) } },
            onDismiss = { step = null }, empty = "수입 분류가 없어요. 웹에서 먼저 만들어 주세요.")
        is Step.OtherAccount -> PickDialog(
            if (s.movement.direction == "out") "보낸 계좌" else "보낸 내 계좌",
            data.accounts.filter { it.id != s.movement.account_id }.map { it.id to it.name },
            onPick = { id -> run("이체로 기록했어요.") { api.resolveMovement(s.movement, "transfer", otherAccountId = id) } },
            onDismiss = { step = null }, empty = "다른 계좌가 없어요. 웹에서 먼저 계좌를 등록해 주세요.",
        )
    }
}

@Composable
private fun Action(text: String, onClick: () -> Unit) {
    Text(text, color = Palette.Brand, fontWeight = FontWeight.SemiBold, fontSize = 13.sp,
        modifier = Modifier.clickable(onClick = onClick).padding(horizontal = 6.dp, vertical = 4.dp))
}

@Composable
private fun ActionDialog(
    unit: MovementUnit, data: BankMovements, onDismiss: () -> Unit, onStep: (Step) -> Unit,
    run: (String, suspend () -> Unit) -> Unit,
) {
    val api = AssetApp.instance.api
    val choices = buildList<Pair<String, () -> Unit>> {
        val out = unit.outgoing
        val inn = unit.incoming
        if (out != null && inn != null) {
            add("이체로 기록 · ${out.account_name} → ${inn.account_name}" to { run("이체로 기록했어요.") { api.resolveMovement(out, "transfer") } })
            add("출금은 지출로 기록 (입금은 따로 정해요)" to { onStep(Step.Expense(out)) })
            add("입금은 수입으로 기록 (출금은 따로 정해요)" to { onStep(Step.Income(inn)) })
            add("둘 다 기록하지 않기" to {
                run("기록하지 않았어요.") {
                    api.resolveMovement(out, "dismiss")
                    // Dismissing one side lets go of its partner, which moves the partner to its next version.
                    api.resolveMovement(inn.copy(version = inn.version + 1), "dismiss")
                }
            })
        } else if (out != null) {
            add("지출로 기록" to { onStep(Step.Expense(out)) })
            if (data.cards.any { it.account_id == out.account_id }) add("체크카드로 낸 지출로 기록" to { onStep(Step.PaidCard(out)) })
            if (data.accounts.size > 1) add("내 다른 계좌로 보낸 이체" to { onStep(Step.OtherAccount(out)) })
            add("기록하지 않기" to { run("기록하지 않았어요.") { api.resolveMovement(out, "dismiss") } })
        } else if (inn != null) {
            add("수입으로 기록" to { onStep(Step.Income(inn)) })
            if (data.accounts.size > 1) add("내 다른 계좌에서 온 이체" to { onStep(Step.OtherAccount(inn)) })
            add("기록하지 않기" to { run("기록하지 않았어요.") { api.resolveMovement(inn, "dismiss") } })
        }
    }
    val m = unit.main
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(won(m.amount_minor) + if (unit.paired) " 이체" else if (m.direction == "out") " 출금" else " 입금", fontWeight = FontWeight.Bold) },
        text = {
            Column {
                Text(
                    listOfNotNull(if (unit.paired) null else m.account_name, m.counterparty, time(m.occurred_at)).joinToString(" · "),
                    fontSize = 13.sp, color = Palette.Text2, modifier = Modifier.padding(bottom = 6.dp),
                )
                choices.forEach { (label, action) ->
                    Text(label, fontSize = 15.sp, modifier = Modifier.fillMaxWidth().clickable(onClick = action).padding(vertical = 12.dp))
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("닫기", color = Palette.Brand) } },
    )
}

/** Expense categories, grouped the way the expense entry shows them. */
@Composable
private fun ExpenseCategoryPick(onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val options = rememberLoader { AssetApp.instance.api.options() }
    val items = (options.state as? Load.Ok)?.value?.let { groupCategories(it.categories) }
        ?.flatMap { (group, list) -> list.map { it.id to "$group · ${it.name}" } }
    PickDialog(
        "지출 분류", items.orEmpty(), onPick = onPick, onDismiss = onDismiss,
        empty = when (options.state) {
            is Load.Failed -> "분류를 불러오지 못했어요."
            Load.Loading -> "분류를 불러오는 중이에요."
            else -> "지출 분류가 없어요. 웹에서 먼저 만들어 주세요."
        },
    )
}
