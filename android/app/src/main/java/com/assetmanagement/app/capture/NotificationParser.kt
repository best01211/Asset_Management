package com.assetmanagement.app.capture

import java.time.Instant
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Reads amount, merchant and time from a Korean bank or card payment notification.
 * Card apps word these differently, so it looks for common shapes and gives up with a failure code
 * (which puts the event in the web recovery list) rather than guessing.
 */
object NotificationParser {
    sealed interface Result {
        data class Parsed(val merchant: String, val amount: Long, val occurredAt: String) : Result
        data class Failed(val code: String) : Result
        /** Not a payment: a deposit, a cancellation, an ad, or no amount at all. */
        data object Ignore : Result
    }

    private val seoul: ZoneId = ZoneId.of("Asia/Seoul")
    private val amountPattern = Regex("""([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*원""")
    private val timePattern = Regex("""(\d{1,2})[/.-](\d{1,2})\s*(\d{1,2}):(\d{2})(?::\d{2})?""")
    private val atPattern = Regex("""([^\n,]+?)에서\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*원""")
    private val paymentWords = listOf("승인", "결제", "사용", "출금", "이용")
    private val skipWords = listOf("취소", "거절", "입금", "환불", "충전")
    private val notAmountBefore = listOf("누적", "잔액", "한도", "잔여", "포인트", "적립")
    private val noise = Regex(
        """(\[[^]]*]|\([^)]*\)|승인|일시불|할부|\d+개월|체크카드|신용카드|체크|신용|카드|결제|사용|이용|출금|님|""" +
            """[가-힣]\*[가-힣*]*|\d{1,2}[/.-]\d{1,2}|\d{1,2}:\d{2}|[0-9,]+\s*원|\d{3,})""",
    )

    fun parse(title: String?, text: String?, postedAt: Long): Result {
        val full = listOfNotNull(title, text).joinToString("\n").replace(' ', ' ').trim()
        if (full.isEmpty()) return Result.Ignore
        if (skipWords.any { it in full }) return Result.Ignore
        val amount = amount(full)
        if (paymentWords.none { it in full }) return Result.Ignore
        if (amount == null) return Result.Failed("missing_fields")
        val merchant = merchant(full) ?: return Result.Failed("missing_fields")
        return Result.Parsed(merchant, amount, occurredAt(full, postedAt))
    }

    // Card number endings. Four digits that are not part of an amount, a date, a time or an account number.
    private const val notAfterDigits = """(?![\d,.:/\-원])"""
    private val digitPatterns = listOf(
        // 신한카드(1234)승인, KB국민카드1234승인, 신한체크(1234), 체크카드 1234
        Regex("""(?:카드|체크|신용)[^\d\n]{0,4}?\(?\s*(\d{4})\s*\)?$notAfterDigits"""),
        // 삼성1234승인, 우리(1234) 승인
        Regex("""(?<![\d,.:/\-])\(?(\d{4})\)?\s*승인"""),
        // ****1234, *1234, 끝자리 1234, 끝번호:1234
        Regex("""(?:\*+-?|끝\s*(?:4\s*)?(?:자리|번호)\s*:?\s*)(\d{4})$notAfterDigits"""),
    )

    /** The last four digits of the card a notification names, or null when it shows none. */
    fun cardDigits(title: String?, text: String?): String? {
        val full = listOfNotNull(title, text).joinToString("\n").replace(' ', ' ')
        return digitPatterns.firstNotNullOfOrNull { it.find(full)?.groupValues?.get(1) }
    }

    private fun amount(full: String): Long? = amountPattern.findAll(full).firstOrNull { match ->
        val before = full.substring(maxOf(0, match.range.first - 6), match.range.first)
        notAmountBefore.none { it in before }
    }?.groupValues?.get(1)?.replace(",", "")?.toLongOrNull()?.takeIf { it > 0 }

    private fun clean(part: String) = part.replace(noise, " ").replace(Regex("""\s+"""), " ").trim().trim('-', ':', '/', '|', '·')

    private fun merchant(full: String): String? {
        atPattern.find(full)?.let { match ->
            clean(match.groupValues[1]).takeIf { it.length >= 2 }?.let { return it.take(60) }
        }
        val lines = full.lines().map { it.trim() }.filter { it.isNotEmpty() }
        // Most card apps put the merchant right after the date and time, before 누적/잔액.
        lines.forEachIndexed { index, line ->
            val time = timePattern.find(line) ?: return@forEachIndexed
            val rest = line.substring(time.range.last + 1).substringBefore("누적").substringBefore("잔액")
            clean(rest).takeIf { it.length >= 2 }?.let { return it.take(60) }
            lines.getOrNull(index + 1)?.substringBefore("누적")?.substringBefore("잔액")?.let(::clean)
                ?.takeIf { it.length >= 2 }?.let { return it.take(60) }
        }
        return null
    }

    private fun occurredAt(full: String, postedAt: Long): String {
        val posted = LocalDateTime.ofInstant(Instant.ofEpochMilli(postedAt), seoul)
        val local = timePattern.find(full)?.let { match ->
            val (month, day, hour, minute) = match.destructured
            runCatching {
                var candidate = LocalDateTime.of(posted.year, month.toInt(), day.toInt(), hour.toInt(), minute.toInt())
                if (candidate.isAfter(posted.plusDays(1))) candidate = candidate.minusYears(1)
                candidate
            }.getOrNull()
        } ?: posted.withNano(0)
        return OffsetDateTime.of(local, ZoneOffset.ofHours(9)).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
    }
}
