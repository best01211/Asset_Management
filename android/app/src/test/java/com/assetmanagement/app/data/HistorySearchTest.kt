package com.assetmanagement.app.data

import org.junit.Assert.assertEquals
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

    private fun row(id: String, vararg categories: String) = HistoryRow(
        id = id, name = "가게", date = "2026-12-05T09:41:00+09:00", amount = "1000", currency = "KRW", kind = "purchase_debit",
        categories = categories.map { Option(it, it) },
    )

    @Test fun categoryTagFiltersAndNoTagKeepsAll() {
        assertTrue(matchesCategory(coffee, null))
        assertTrue(matchesCategory(coffee, "간식/카페"))
        assertFalse(matchesCategory(coffee, "문화생활"))
        assertTrue(matchesCategory(row("s", "식비", "생활용품"), "생활용품"))
    }

    @Test fun tagsAreMostUsedFirstWithThePickedOneLeading() {
        val rows = listOf(row("1", "문화생활"), row("2", "문화생활"), row("3", "간식/카페"), row("4", "택시비"), row("5", "택시비", "택시비"))
        assertEquals(listOf("문화생활", "택시비", "간식/카페"), categoryTags(rows))
        assertEquals(listOf("간식/카페", "문화생활", "택시비"), categoryTags(rows, "간식/카페"))
        assertEquals(listOf("약국", "문화생활", "택시비", "간식/카페"), categoryTags(rows, "약국"))
    }
}
