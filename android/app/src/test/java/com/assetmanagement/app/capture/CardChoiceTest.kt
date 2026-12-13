package com.assetmanagement.app.capture

import com.assetmanagement.app.data.CardLink
import com.assetmanagement.app.data.NotificationUpload
import org.junit.Assert.assertEquals
import org.junit.Test

class CardChoiceTest {
    private val credit = CardLink("credit-card", "1234")
    private val check = CardLink("check-card", "5678")

    @Test fun oneLinkedCardIsAlwaysThatCard() {
        assertEquals("credit-card", chooseCard(listOf(CardLink("credit-card")), null))
        assertEquals("credit-card", chooseCard(listOf(credit), "9999"))
    }

    @Test fun severalCardsUseTheMatchingEnding() {
        assertEquals("check-card", chooseCard(listOf(credit, check), "5678"))
        assertEquals("credit-card", chooseCard(listOf(credit, check), "1234"))
    }

    @Test fun severalCardsWithoutAMatchAreAmbiguous() {
        assertEquals(null, chooseCard(listOf(credit, check), null))
        assertEquals(null, chooseCard(listOf(credit, check), "0000"))
        assertEquals(null, chooseCard(listOf(credit, CardLink("other", "1234")), "1234"))
        assertEquals(null, chooseCard(listOf(credit, CardLink("no-digits")), null))
    }

    private val parsed = NotificationUpload(
        "android:1", "com.shinhan.card", "2026-12-09T14:00:00+09:00",
        parsed = NotificationUpload.Parsed("김밥천국", 12000, "2026-12-09T13:59:00+09:00"),
    )

    @Test fun matchedPaymentKeepsItsValuesWithTheCard() {
        assertEquals(parsed.copy(card_id = "check-card"), withCard(parsed, listOf(credit, check), "5678"))
    }

    @Test fun unmatchedPaymentGoesToRecoveryAsAmbiguous() {
        assertEquals(
            parsed.copy(parsed = null, failure = "ambiguous_payment"),
            withCard(parsed, listOf(credit, check), null),
        )
    }

    @Test fun parseFailureKeepsItsCode() {
        val failed = parsed.copy(parsed = null, failure = "missing_fields")
        assertEquals(failed, withCard(failed, listOf(credit, check), null))
        assertEquals(failed.copy(card_id = "credit-card"), withCard(failed, listOf(credit), null))
    }

    @Test fun aCardLinkedToAnyAppIsTaken() {
        val links = mapOf("shinhan" to listOf(credit, check), "kb" to emptyList(), "samsung" to listOf(CardLink("pay-card")))
        assertEquals(setOf("credit-card", "check-card", "pay-card"), linkedCardIds(links))
        assertEquals(emptySet<String>(), linkedCardIds(emptyMap()))
    }

    private val woori = com.assetmanagement.app.data.AccountLink("woori-account", "325")
    private val shinhan = com.assetmanagement.app.data.AccountLink("shinhan-account", "7298")
    private val deposit = NotificationUpload(
        "android:2", "com.example.bank", "2026-12-08T09:30:12+09:00",
        movement = NotificationUpload.Movement(null, "in", 50000, "2026-12-08T09:30:00+09:00", "홍길동"),
    )

    @Test fun accountIsChosenByTheDigitsTheNotificationShows() {
        assertEquals("woori-account", chooseAccount(listOf(woori), null))
        assertEquals("woori-account", chooseAccount(listOf(woori, shinhan), "1002343325"))
        assertEquals("shinhan-account", chooseAccount(listOf(woori, shinhan), "7298"))
        assertEquals(null, chooseAccount(listOf(woori, shinhan), null))
        assertEquals(null, chooseAccount(listOf(woori, shinhan.copy(digits = null)), "1111"))
    }

    @Test fun movementWithoutAKnownAccountWaitsForRecovery() {
        assertEquals("shinhan-account", withAccount(deposit, listOf(woori, shinhan), "7298").movement?.account_id)
        assertEquals(deposit.copy(movement = null, failure = "ambiguous_payment"), withAccount(deposit, listOf(woori, shinhan), "9999"))
        assertEquals(setOf("woori-account", "shinhan-account"), linkedAccountIds(mapOf("a" to listOf(woori), "b" to listOf(shinhan))))
    }
}
