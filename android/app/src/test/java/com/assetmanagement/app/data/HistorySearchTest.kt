package com.assetmanagement.app.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HistorySearchTest {
    private val coffee = HistoryRow(
        id = "1", name = "Starbucks 강남R", date = "2026-12-05T09:41:00+09:00", amount = "5600", currency = "KRW",
        kind = "purchase_credit", categories = listOf(Option("c", "간식/카페")), payment = "내일배움 신용카드 (신한)",
        annotation = HistoryRow.Annotation(memo = "팀 회의 커피", tags = listOf("업무")),
    )

    @Test fun blankMatchesEverything() {
        assertTrue(matchesSearch(coffee, ""))
        assertTrue(matchesSearch(coffee, "   "))
    }

    @Test fun findsMerchantCategoryCardMemoAndTag() {
        assertTrue(matchesSearch(coffee, "starbucks"))
        assertTrue(matchesSearch(coffee, "카페"))
        assertTrue(matchesSearch(coffee, "신한"))
        assertTrue(matchesSearch(coffee, "회의"))
        assertTrue(matchesSearch(coffee, "업무"))
    }

    @Test fun findsAmountWrittenAnyWay() {
        assertTrue(matchesSearch(coffee, "5600"))
        assertTrue(matchesSearch(coffee, "5,600"))
        assertTrue(matchesSearch(coffee, "5,600원"))
        assertTrue(matchesSearch(coffee, "₩5,600"))
        assertFalse(matchesSearch(coffee, "7000"))
    }

    @Test fun everyWordMustMatch() {
        assertTrue(matchesSearch(coffee, "카페 신한"))
        assertFalse(matchesSearch(coffee, "카페 국민"))
    }
}
