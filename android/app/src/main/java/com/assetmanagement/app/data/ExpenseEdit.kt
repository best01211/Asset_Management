package com.assetmanagement.app.data

import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** A way to pay: a card, or a cash/bank account paid directly. Two payers are the same way when [same] says so. */
data class Payer(val label: String, val method: String, val accountId: String, val cardId: String?) {
    fun same(other: Payer?) = other != null && method == other.method && accountId == other.accountId && cardId == other.cardId
}

/** The ways to pay the + entry offers: cash accounts, then the active cards. */
fun payers(options: PurchaseOptions): List<Payer> {
    val cash = options.accounts.filter { it.kind == "asset" && "현금" in it.name }
        .map { Payer(it.name, "cash", it.id, null) }
    val cards = options.cards.filter { it.active }.map {
        Payer(it.name, if (it.kind == "credit") "credit_card" else "debit_card", it.account_id, it.id)
    }
    return cash + cards
}

/** What an expense form starts from when it fixes an expense that already exists. */
data class ExpenseStart(
    val merchant: String,
    val amount: Long,
    val date: LocalDate,
    val time: LocalTime,
    val categoryId: String?,
    val payer: Payer?,
)

/** What an expense form saves. [occurredAt] is an ISO time with the Seoul offset. */
data class ExpenseValues(val merchant: String, val amount: Long, val occurredAt: String, val payer: Payer, val categoryId: String)

private val seoul: ZoneId = ZoneId.of("Asia/Seoul")

fun seoulTime(iso: String): OffsetDateTime = runCatching { OffsetDateTime.parse(iso) }
    .getOrElse { LocalDate.parse(iso.take(10)).atStartOfDay(seoul).toOffsetDateTime() }
    .atZoneSameInstant(seoul).toOffsetDateTime()

/** The day at that Seoul time, but never later than [now], so a fixed expense never lands in the future. */
fun occurredAt(date: LocalDate, time: LocalTime, now: OffsetDateTime = OffsetDateTime.now(seoul)): String {
    val at = OffsetDateTime.of(date, time.withNano(0), ZoneOffset.ofHours(9))
    val capped = if (at.isAfter(now)) now.withOffsetSameInstant(ZoneOffset.ofHours(9)).withNano(0) else at
    return capped.format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
}

private val purchaseMethods = mapOf("purchase_credit" to "credit_card", "purchase_debit" to "debit_card", "purchase_cash" to "cash")

/**
 * A confirmed purchase can be fixed in the app the way the web fixes it: a correction that reverses it, then the
 * right expense entered again. Only won purchases that are not corrected yet qualify, as on the web.
 */
fun canCorrect(row: HistoryRow) = row.kind in purchaseMethods && row.currency == "KRW" && !row.reversed

/**
 * How a confirmed purchase was paid, among the ways to pay. The card is found by its account and the name the
 * list shows; a purchase without a matching card pays from its account directly.
 */
fun payerFor(row: HistoryRow, options: PurchaseOptions): Payer? {
    val method = purchaseMethods[row.kind] ?: return null
    val accounts = row.accounts.map { it.id }.toSet()
    val cards = options.cards.filter { it.account_id in accounts && (it.kind == "credit") == (method == "credit_card") }
    val card = row.card?.id?.let { id -> cards.firstOrNull { it.id == id } }
        ?: cards.firstOrNull { it.name == row.payment }
        ?: cards.singleOrNull()?.takeIf { method == "credit_card" }
    // An expense recorded without a card, such as a transit bill, and given one later.
    if (method == "cash" && row.card?.id != null && card != null) return Payer(card.name, "debit_card", card.account_id, card.id)
    if (method != "cash" && card != null) return Payer(card.name, method, card.account_id, card.id)
    val account = row.card?.accountId?.let { id -> row.accounts.firstOrNull { it.id == id } } ?: row.accounts.singleOrNull() ?: return null
    return Payer(account.name, method, account.id, null)
}

/** How an expense waiting for approval is paid, named by its card or account. */
fun payerFor(item: PendingItem, options: PurchaseOptions): Payer? {
    val account = item.payment_account_id ?: return null
    val card = item.card_id?.let { id -> options.cards.firstOrNull { it.id == id } }
    val label = card?.name ?: item.card?.name ?: options.accounts.firstOrNull { it.id == account }?.name ?: item.account?.name ?: "결제 수단"
    return Payer(label, item.payment_method, account, item.card_id)
}

/** The ways to pay a form offers: the usual ones, and the one the expense already uses if it is not among them. */
fun payersWith(options: PurchaseOptions, current: Payer?): List<Payer> {
    val ways = payers(options)
    return if (current == null || ways.any { it.same(current) }) ways else ways + current
}

/** The reason a correction made in the app records. The same text each time, so saving again replays it. */
const val APP_CORRECTION_REASON = "앱에서 금액·가게·날짜 고침"
