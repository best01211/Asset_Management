package com.assetmanagement.app.summary

import com.assetmanagement.app.data.Home
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SummaryTextTest {
    private val home = Home(
        today = "2026-12-29", month = "2026-12",
        budget_minor = "1000000", spent_minor = "483822", scheduled_minor = "133590",
        review = Home.Review(count = 2, duplicate_count = 0, won_minor = "15000"),
    )

    @Test fun theBudgetLeftIsAfterRecurringPayments() {
        assertEquals(382_588L, home.availableMinor)
        assertEquals("결제 2건 · ₩15,000이 승인을 기다려요. 이번 달 예산은 ₩382,588 남았어요.", summaryText(home))
    }

    @Test fun recurringPaymentsCanPutItOverBudget() {
        assertEquals(
            "결제 2건 · ₩15,000이 승인을 기다려요. 이번 달 예산을 ₩33,590 넘었어요.",
            summaryText(home.copy(spent_minor = "900000")),
        )
    }

    @Test fun anUnknownBudgetIsLeftOut() {
        val text = "결제 2건 · ₩15,000이 승인을 기다려요."
        assertEquals(text, summaryText(home.copy(scheduled_minor = null)))
        assertEquals(text, summaryText(home.copy(budget_minor = null)))
    }

    @Test fun nothingWaitingMeansNoNotification() {
        assertNull(summaryText(home.copy(review = null)))
        assertNull(summaryText(home.copy(review = Home.Review(0, 0, "0"))))
    }
}
