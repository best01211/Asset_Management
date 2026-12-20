package com.assetmanagement.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime

class RetimeTest {
    private val now = OffsetDateTime.parse("2026-12-21T12:00:00+09:00")
    private val current = OffsetDateTime.parse("2026-12-14T12:00:00+09:00")
    private fun row(kind: String = "card_payment", currency: String = "KRW", reversed: Boolean = false, date: String = "2026-12-14T03:00:00Z") =
        HistoryRow(id = "id", name = "카드 대금", date = date, amount = "69000", currency = currency, kind = kind, reversed = reversed)

    @Test fun purchasesTransfersAndCardPaymentsCanMove() {
        listOf("purchase_credit", "purchase_debit", "purchase_cash", "own_transfer", "card_payment").forEach { assertTrue(canRetime(row(kind = it))) }
    }

    @Test fun othersCannot() {
        listOf("income", "purchase_refund", "purchase_reversal", "transfer_reversal", "balance_adjustment").forEach { assertFalse(canRetime(row(kind = it))) }
        assertFalse(canRetime(row(currency = "USD")))
        assertFalse(canRetime(row(reversed = true)))
        // A row with only a date has no time to fix.
        assertFalse(canRetime(row(date = "2026-12-14")))
    }

    @Test fun theTimeIsSentInSeoulToTheMinute() {
        assertEquals("2026-12-14T18:03:00+09:00", retimeAt(LocalDate.of(2026, 12, 14), LocalTime.of(18, 3, 41)))
        assertEquals("2026-01-02T00:00:00+09:00", retimeAt(LocalDate.of(2026, 1, 2), LocalTime.MIDNIGHT))
    }

    @Test fun aDifferentPastTimeCanBeSaved() {
        assertNull(retimeProblem(current, LocalDate.of(2026, 12, 14), LocalTime.of(18, 3), now))
        // Up to the current minute.
        assertNull(retimeProblem(current, LocalDate.of(2026, 12, 21), LocalTime.of(12, 0), now))
    }

    @Test fun theSameOrALaterTimeCannot() {
        assertEquals("지금 기록된 시각과 같아요. 다른 시각을 골라 주세요.", retimeProblem(current, LocalDate.of(2026, 12, 14), LocalTime.NOON, now))
        // The recorded time compared to the minute, in any offset.
        val utc = OffsetDateTime.parse("2026-12-14T03:00:30Z")
        assertEquals("지금 기록된 시각과 같아요. 다른 시각을 골라 주세요.", retimeProblem(utc, LocalDate.of(2026, 12, 14), LocalTime.NOON, now))
        assertEquals("미래 시각은 고를 수 없어요.", retimeProblem(current, LocalDate.of(2026, 12, 21), LocalTime.of(12, 1), now))
    }

    @Test fun labelsShowTheYearOnlyWhenItDiffers() {
        assertEquals("12월 14일 18:03", retimeLabel(OffsetDateTime.parse("2026-12-14T18:03:00+09:00"), 2026))
        assertEquals("2025년 1월 2일 09:05", retimeLabel(OffsetDateTime.parse("2025-01-02T09:05:00+09:00"), 2026))
    }

    @Test fun refusalsReadAsSentences() {
        assertEquals("이미 정정했거나 시각을 고친 거래예요. 새로 고침해 주세요.", retimeErrorText(ApiException(409, "TRANSACTION_ALREADY_REVERSED")))
        assertEquals("카드 명세서에 반영한 대금이에요. PC 웹 카드 명세서에서 먼저 빼 주세요.", retimeErrorText(ApiException(409, "CARD_PAYMENT_ON_STATEMENT")))
        // Anything else reads as elsewhere in the app.
        assertEquals(errorText(ApiException(401, "UNAUTHORIZED")), retimeErrorText(ApiException(401, "UNAUTHORIZED")))
    }
}
