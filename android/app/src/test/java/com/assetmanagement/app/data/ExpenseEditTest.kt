package com.assetmanagement.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime

class ExpenseEditTest {
    private val options = PurchaseOptions(
        accounts = listOf(
            AccountOption("cash", "현금", "asset"), AccountOption("bank", "국민 통장", "asset"),
            AccountOption("shinhan-due", "신한카드 대금", "liability"),
        ),
        categories = listOf(CategoryOption("cafe", "간식/카페")),
        cards = listOf(
            CardOption("shinhan", "신한 Deep", "credit", "shinhan-due"),
            CardOption("kb-check", "국민 체크", "debit", "bank"),
            CardOption("kb-check-2", "국민 체크 2", "debit", "bank"),
        ),
    )

    private fun row(kind: String, payment: String?, accounts: List<Option>, card: HistoryRow.CardLink? = null, reversed: Boolean = false) =
        HistoryRow("t", "스타벅스", "2026-12-05T09:41:00+09:00", "5600", "KRW", kind, payment = payment, accounts = accounts, card = card, reversed = reversed)

    @Test fun creditPurchaseFindsItsCardByName() {
        val payer = payerFor(row("purchase_credit", "신한 Deep", listOf(Option("shinhan-due", "신한카드 대금"))), options)
        assertEquals(Payer("신한 Deep", "credit_card", "shinhan-due", "shinhan"), payer)
    }

    @Test fun checkCardPurchaseUsesTheLinkedCard() {
        val payer = payerFor(row("purchase_debit", "국민 체크 2", listOf(Option("bank", "국민 통장")), HistoryRow.CardLink("kb-check-2", "bank")), options)
        assertEquals("kb-check-2", payer?.cardId)
        assertEquals("debit_card", payer?.method)
    }

    @Test fun checkPurchaseWithoutCardPaysFromTheAccount() {
        val payer = payerFor(row("purchase_debit", "체크카드", listOf(Option("bank", "국민 통장")), HistoryRow.CardLink(null, "bank")), options)
        assertEquals(Payer("국민 통장", "debit_card", "bank", null), payer)
    }

    @Test fun cashPurchasePaysFromTheCashAccount() {
        assertEquals(Payer("현금", "cash", "cash", null), payerFor(row("purchase_cash", "현금", listOf(Option("cash", "현금"))), options))
    }

    @Test fun accountPaymentGivenACardLaterPaysWithThatCard() {
        val payer = payerFor(row("purchase_cash", "국민 체크", listOf(Option("bank", "국민 통장")), HistoryRow.CardLink("kb-check", "bank")), options)
        assertEquals(Payer("국민 체크", "debit_card", "bank", "kb-check"), payer)
        // Without one it stays a payment from the account.
        assertEquals(Payer("국민 통장", "cash", "bank", null),
            payerFor(row("purchase_cash", "현금", listOf(Option("bank", "국민 통장")), HistoryRow.CardLink(null, "bank")), options))
    }

    @Test fun nonPurchaseHasNoPayer() {
        assertNull(payerFor(row("income", null, listOf(Option("bank", "국민 통장"))), options))
    }

    @Test fun pendingExpenseKeepsItsCardAndAccount() {
        val item = PendingItem("p", "GS25", "3000", "KRW", "2026-12-08T10:00:00+09:00", "debit_card", "pending_review", 2,
            payment_account_id = "bank", card_id = "kb-check")
        assertEquals(Payer("국민 체크", "debit_card", "bank", "kb-check"), payerFor(item, options))
    }

    @Test fun formOffersTheCurrentPayerWhenItIsNotUsual() {
        val bank = Payer("국민 통장", "debit_card", "bank", null)
        assertEquals(payers(options).size + 1, payersWith(options, bank).size)
        assertEquals(payers(options).size, payersWith(options, payers(options).first()).size)
    }

    @Test fun onlyUncorrectedWonPurchasesCanBeCorrected() {
        assertTrue(canCorrect(row("purchase_credit", null, emptyList())))
        assertFalse(canCorrect(row("purchase_credit", null, emptyList(), reversed = true)))
        assertFalse(canCorrect(row("income", null, emptyList())))
        assertFalse(canCorrect(row("purchase_credit", null, emptyList()).copy(currency = "USD")))
    }

    @Test fun fixedExpenseNeverLandsInTheFuture() {
        val now = OffsetDateTime.parse("2026-12-09T10:00:00+09:00")
        assertEquals("2026-12-05T21:30:00+09:00", occurredAt(LocalDate.parse("2026-12-05"), LocalTime.of(21, 30), now))
        assertEquals("2026-12-09T10:00:00+09:00", occurredAt(LocalDate.parse("2026-12-09"), LocalTime.of(21, 30), now))
    }

    @Test fun seoulTimeReadsUtcInSeoul() {
        val time = seoulTime("2026-12-04T16:30:00+00:00")
        assertEquals(LocalDate.parse("2026-12-05"), time.toLocalDate())
        assertEquals(LocalTime.of(1, 30), time.toLocalTime())
    }
}
