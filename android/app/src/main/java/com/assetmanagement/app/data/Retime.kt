package com.assetmanagement.app.data

import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

// Moving a confirmed transaction to the right date and time, by the rules of retime_transaction on the server: only
// the time changes; the original is corrected and the same transaction is recorded again at the new time.

/** The kinds whose time can be fixed: purchases, transfers between own accounts and card bill payments. */
val retimableKinds = setOf("purchase_credit", "purchase_debit", "purchase_cash", "own_transfer", "card_payment")

/** The reasons offered as one-tap choices, the same as on the web. */
val retimeReasons = listOf("은행 알림으로 실제 시각 확인", "시각을 추정해 기록함", "결제 알림 시각과 다름")

/** A won transaction that has not been corrected and carries a time of day, not just a date. */
fun canRetime(row: HistoryRow) = row.kind in retimableKinds && row.currency == "KRW" && !row.reversed && row.date.length > 10

/** "2026-12-14T18:03:00+09:00": the picked Seoul day and minute. */
fun retimeAt(date: LocalDate, time: LocalTime): String =
    OffsetDateTime.of(date, time.withSecond(0).withNano(0), ZoneOffset.ofHours(9)).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

/** Why the picked time cannot be saved yet, or null when it can. [now] is the current Seoul time. */
fun retimeProblem(current: OffsetDateTime, date: LocalDate, time: LocalTime, now: OffsetDateTime): String? {
    val picked = OffsetDateTime.parse(retimeAt(date, time))
    return when {
        picked.isAfter(now) -> "미래 시각은 고를 수 없어요."
        picked.toInstant() == current.withSecond(0).withNano(0).toInstant() -> "지금 기록된 시각과 같아요. 다른 시각을 골라 주세요."
        else -> null
    }
}

/** "12월 14일 18:03", with the year when it is not [thisYear]. */
fun retimeLabel(time: OffsetDateTime, thisYear: Int): String =
    (if (time.year != thisYear) "${time.year}년 " else "") + "${time.monthValue}월 ${time.dayOfMonth}일 " + "%02d:%02d".format(time.hour, time.minute)

/** The Seoul month a time falls in. */
fun seoulMonth(iso: String): YearMonth = YearMonth.from(OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.of("Asia/Seoul")))

/** The first and last day of [month], as the history API takes them. */
fun monthRange(month: YearMonth): Pair<String, String> = month.atDay(1).toString() to month.atEndOfMonth().toString()

/**
 * What the list says after a transaction moved to [at], when that is outside [shown], the month the list shows:
 * the new time and that it left the list. Null when the move stays in [shown].
 */
fun movedNotice(what: String, at: String, shown: YearMonth): String? {
    val month = seoulMonth(at)
    if (month == shown) return null
    val time = OffsetDateTime.parse(at).atZoneSameInstant(ZoneId.of("Asia/Seoul")).toOffsetDateTime()
    val name = (if (month.year != shown.year) "${month.year}년 " else "") + "${month.monthValue}월"
    return "$what 시각을 ${retimeLabel(time, shown.year)}(으)로 고쳤어요. $name 거래라 이번 달 목록에서 빠졌어요."
}

/** A sentence for a refusal of the move; other errors read as everywhere else in the app. */
fun retimeErrorText(error: Throwable): String = when ((error as? ApiException)?.code) {
    "TRANSACTION_ALREADY_REVERSED" -> "이미 정정했거나 시각을 고친 거래예요. 새로 고침해 주세요."
    "SAME_OCCURRED_AT" -> "지금 기록된 시각과 같아요. 다른 시각을 골라 주세요."
    "PURCHASE_HAS_REFUNDS" -> "환불 기록이 있는 구매는 시각을 고칠 수 없어요."
    "TRANSFER_HAS_FEE" -> "수수료가 붙은 이체는 시각을 고칠 수 없어요."
    "TRANSFER_LINKED_TO_GOAL" -> "목표 저축으로 옮긴 이체예요. 목표 저축에서 정리해 주세요."
    "CARD_PAYMENT_ON_STATEMENT" -> "카드 명세서에 반영한 대금이에요. PC 웹 카드 명세서에서 먼저 빼 주세요."
    "TRANSACTION_NOT_RETIMABLE" -> "이 거래는 시각을 고칠 수 없어요."
    "CATEGORY_UNAVAILABLE" -> "이 구매의 카테고리를 지금은 쓸 수 없어요. 카테고리를 다시 켠 뒤 고쳐 주세요."
    "ACCOUNT_CATEGORY_MISMATCH" -> "이 구매의 계좌나 카테고리를 지금은 쓸 수 없어요."
    "MOVEMENT_ACCOUNT_MISMATCH" -> "이 기록의 계좌를 지금은 쓸 수 없어요."
    "CARD_ACCOUNT_MISMATCH" -> "이 구매의 카드를 지금은 쓸 수 없어요."
    "IDEMPOTENCY_KEY_REUSED" -> "같은 요청이 다른 값으로 들어왔어요. 화면을 닫고 다시 해 주세요."
    "INVALID_INPUT" -> "날짜·시각과 사유를 확인해 주세요. 미래 시각은 쓸 수 없어요."
    "TRANSACTION_NOT_FOUND" -> "시각을 고칠 거래를 찾지 못했어요. 새로 고침해 주세요."
    else -> errorText(error)
}
