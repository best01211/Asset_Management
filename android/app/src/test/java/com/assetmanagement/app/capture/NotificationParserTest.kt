package com.assetmanagement.app.capture

import com.assetmanagement.app.capture.NotificationParser.Result
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

class NotificationParserTest {
    // 2026-12-08 09:45 Seoul
    private val posted = LocalDateTime.of(2026, 12, 8, 9, 45).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()

    @Test fun cardAppMultiline() {
        val result = NotificationParser.parse("KB국민카드", "KB국민카드1234승인\n홍*동님\n5,600원 일시불\n12/08 09:41\n스타벅스강남R\n누적1,234,000원", posted)
        assertEquals(Result.Parsed("스타벅스강남R", 5600, "2026-12-08T09:41:00+09:00"), result)
    }

    @Test fun cardAppSingleLine() {
        val result = NotificationParser.parse("신한카드", "신한카드(1234)승인 홍*동 12,000원(일시불)12/08 09:30 김밥천국 누적 512,300원", posted)
        assertEquals(Result.Parsed("김밥천국", 12000, "2026-12-08T09:30:00+09:00"), result)
    }

    @Test fun payAppSentence() {
        val result = NotificationParser.parse("결제 완료", "GS25 역삼점에서 3,200원 결제했어요", posted)
        assertEquals(Result.Parsed("GS25 역삼점", 3200, "2026-12-08T09:45:00+09:00"), result)
    }

    @Test fun ignoresDepositsAndCancellations() {
        assertEquals(Result.Ignore, NotificationParser.parse("입출금", "급여 3,000,000원 입금", posted))
        assertEquals(Result.Ignore, NotificationParser.parse("신한카드", "신한카드(1234)승인취소 5,600원 스타벅스", posted))
        assertEquals(Result.Ignore, NotificationParser.parse("쿠팡", "오늘의 특가를 확인하세요", posted))
    }

    @Test fun skipsCumulativeAmountAndYearBoundary() {
        val jan = LocalDateTime.of(2027, 1, 1, 0, 5).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
        val result = NotificationParser.parse("현대카드", "현대카드 승인\n누적 300,000원\n45,000원\n12/31 23:58\n쿠팡", jan)
        assertEquals(Result.Parsed("쿠팡", 45000, "2026-12-31T23:58:00+09:00"), result)
    }

    // Shapes seen on the phone on 2026-12-08 (account digits replaced).
    @Test fun bankWithdrawalWithSecondsDoesNotTakeSecondsAsMerchant() {
        val result = NotificationParser.parse("우리WON뱅킹 입출금알림", "[출금] 토스 노진우 1,000원\n1002-000-000***계좌 12/08 16:13:08", posted)
        assertEquals(Result.Failed("missing_fields"), result)
    }

    @Test fun bankDepositIsIgnored() {
        assertEquals(Result.Ignore, NotificationParser.parse("입금", "1,000원 노진우 입출금(0000)\n12.08 16:13 잔액 84,627원", posted))
    }

    @Test fun paymentWithoutMerchantFails() {
        assertEquals(Result.Failed("missing_fields"), NotificationParser.parse("카드", "승인 5,000원", posted))
    }

    // Card endings, so one card company app with several cards can tell them apart.
    @Test fun readsCardEndingInCommonShapes() {
        fun digits(title: String?, text: String) = NotificationParser.cardDigits(title, text)
        // The 신한카드 app's shape, confirmed on the phone on 2026-12-09.
        assertEquals("1234", digits("신한카드", "신한카드(1234)승인 홍*동 12,000원(일시불)12/08 09:30 김밥천국 누적 512,300원"))
        assertEquals("1234", digits("KB국민카드", "KB국민카드1234승인\n홍*동님\n5,600원 일시불\n12/08 09:41\n스타벅스강남R"))
        assertEquals("5678", digits(null, "[신한체크승인] 신한체크(5678) 홍*동 3,000원 12/08 10:00 GS25"))
        assertEquals("4321", digits("삼성카드", "삼성4321승인 홍*동\n8,900원 일시불\n12/08 12:10 배달의민족"))
        assertEquals("9876", digits("결제 알림", "체크카드 ****9876 15,000원 결제 12/08 18:20 올리브영"))
        assertEquals("2468", digits("결제 알림", "카드 끝자리 2468 사용 4,500원 메가커피"))
    }

    @Test fun noCardEndingWhenOnlyAmountsDatesAndAccounts() {
        fun digits(title: String?, text: String) = NotificationParser.cardDigits(title, text)
        assertEquals(null, digits("현대카드", "현대카드 승인\n누적 300,000원\n45,000원\n12/31 23:58\n쿠팡"))
        assertEquals(null, digits("우리WON뱅킹 입출금알림", "[출금] 토스 노진우 1,000원\n1002-000-000***계좌 12/08 16:13:08"))
        assertEquals(null, digits("신한카드", "신한카드 2026.12.08 승인 1500원 편의점"))
        assertEquals(null, digits("결제 완료", "GS25 역삼점에서 3,200원 결제했어요"))
    }

    // The 신한 SOL페이 app's check card notification, as shown on the phone on 2026-12-17. Its title is empty.
    private val solPay = "[신한체크승인] 노*우(1454)\n- 승인일시: 12/17 19:11\n- 승인금액: 29,990원\n- 가맹점명: 쿠팡페이\n\n[신한카드 1544-7000]"
    private val solPayPosted = LocalDateTime.of(2026, 12, 17, 19, 11, 2).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()

    @Test fun labelledCheckCardPayment() {
        assertEquals(Result.Parsed("쿠팡페이", 29990, "2026-12-17T19:11:00+09:00"), NotificationParser.parse("", solPay, solPayPosted))
        assertEquals("1454", NotificationParser.cardDigits("", solPay))
        assertEquals(null, NotificationParser.movement("", solPay, solPayPosted))
    }

    @Test fun merchantLabelIsNotPartOfTheName() {
        // The label also comes right after the time, and the name keeps words that are noise elsewhere.
        val result = NotificationParser.parse(null, "[신한체크승인] 노*우(1454)\n- 승인금액: 100원\n- 승인일시: 12/08 09:02\n- 가맹점명: 카카오T일반택시_5", posted)
        assertEquals(Result.Parsed("카카오T일반택시_5", 100, "2026-12-08T09:02:00+09:00"), result)
        assertEquals(Result.Parsed("우리카드결제", 100, "2026-12-08T09:02:00+09:00"),
            NotificationParser.parse(null, "[신한체크승인] 노*우(1454)\n- 승인금액: 100원\n- 승인일시: 12/08 09:02\n- 가맹점명: 우리카드결제", posted))
    }

    @Test fun labelledCancellationIsIgnored() {
        assertEquals(Result.Ignore, NotificationParser.parse("", solPay.replace("체크승인]", "체크승인취소]"), solPayPosted))
    }

    // The KB스타뱅킹 app's check card payment, rebuilt from what versions before this read from it on 2026-12-20
    // ("**-*** 모두의주차장 15,") and the app's receipt of that payment (모두의주차장(구), 15,000원, 20:21).
    // Its text is written like a bank message: a masked account number and an amount without 원 after the merchant.
    private val kbPosted = LocalDateTime.of(2026, 12, 20, 20, 21, 39).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
    private val kbText = "노*우님 12/20 20:21 942002-**-***045 모두의주차장(구) 체크카드출금 15,000 잔액 123,456"

    @Test fun kbStarBankingCheckCardPayment() {
        assertEquals(Result.Parsed("모두의주차장", 15000, "2026-12-20T20:21:00+09:00"),
            NotificationParser.parse("출금 15,000원", kbText, kbPosted))
        assertEquals(null, NotificationParser.movement("출금 15,000원", kbText, kbPosted))
        // The app cuts long merchant names short, as it did with 카카오MY구 for 카카오MY구독.
        assertEquals(Result.Parsed("카카오MY구", 4900, "2026-12-14T09:21:00+09:00"),
            NotificationParser.parse("출금 4,900원", "노*우님 12/14 09:21 942002-**-***045 카카오MY구 체크카드출금 4,900 잔액 98,765", kbPosted))
    }

    @Test fun maskedAccountWithoutDashesIsNotPartOfTheName() {
        assertEquals(Result.Parsed("KB 오픈뱅킹", 29000, "2026-12-18T15:50:00+09:00"),
            NotificationParser.parse("출금 29,000원", "노*우님 12/18 15:50 9420**045 KB 오픈뱅킹 체크카드출금 29,000 잔액 1,000", kbPosted))
    }

    private fun movement(title: String?, text: String?) = NotificationParser.movement(title, text, posted)

    @Test fun bankDepositNamesItsAccountEnding() {
        // 입출금 is the kind of notice; the title says which way the money went.
        assertEquals(
            NotificationParser.Movement("in", 50000, "홍길동", "2026-12-08T09:30:00+09:00", "7298", 110627),
            movement("입금", "50,000원 홍길동 입출금(7298) 12.08 09:30 잔액 110,627원"),
        )
    }

    @Test fun bankWithdrawalWithMaskedAccountNumber() {
        assertEquals(
            NotificationParser.Movement("out", 50000, "토스 홍길동", "2026-12-08T09:30:00+09:00", "1002343325", 3000),
            movement("우리WON뱅킹 입출금알림", "[출금] 토스 홍길동 50,000원 1002-343-325***계좌 12/08 09:30:12 잔액 3,000원"),
        )
        // Cut short on the lock screen, it still has what is needed.
        assertEquals("out", movement("우리WON뱅킹 입출금알림", "[출금] 토스 홍길동 50,000원 1002-343-325***계좌 12/08 09:30:…")?.direction)
    }

    @Test fun bankWithdrawalToACardCompanyIsAMovement() {
        // The bank's own account tag shows it is an account notice, even when the other party's name has 카드 in it.
        assertEquals(
            NotificationParser.Movement("out", 50000, "신한카드", "2026-12-08T09:30:00+09:00", "7298", 110627),
            movement("출금", "50,000원 신한카드 입출금(7298) 12.08 09:30 잔액 110,627원"),
        )
        assertEquals(null, movement("출금", "50,000원 신한체크카드 입출금(7298) 12.08 09:30 잔액 110,627원"))
    }

    @Test fun shinhanCardBillAsTheSolAppShowsIt() {
        // The 신한 SOL notice of a card bill paid on 2026-12-14, as the phone showed it: title 출금, two lines, two spaces.
        val shown = LocalDateTime.of(2026, 12, 14, 18, 3, 20).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
        assertEquals(
            NotificationParser.Movement("out", 69000, "신한카드", "2026-12-14T18:03:00+09:00", "7298", 66920),
            NotificationParser.movement("출금", "69,000원 신한카드 입출금(7298)\n12.14 18:03 잔액  66,920원", shown),
        )
    }

    @Test fun balanceIsReadWhenShownAndOnlyThen() {
        assertEquals(null, movement("우리WON뱅킹 입출금알림", "[출금] 토스 홍길동 50,000원 1002-343-325***계좌 12/08 09:30:…")?.balance)
        assertEquals(-12000L, movement("출금", "5,000원 홍길동 입출금(7298) 12.08 09:30 잔액 -12,000원")?.balance)
        assertEquals(0L, movement("출금", "5,000원 홍길동 입출금(7298) 12.08 09:30 잔액: 0원")?.balance)
    }

    @Test fun plainBankWithdrawalHasNoMerchantButIsAMovement() {
        // Read as a payment this fails with missing_fields, which is what app versions before bank movements sent.
        val text = "23,000원 배달의민족 입출금(7298) 12.08 09:30 잔액 110,627원"
        assertEquals(Result.Failed("missing_fields"), NotificationParser.parse("출금", text, posted))
        assertEquals("배달의민족", movement("출금", text)?.counterparty)
    }

    @Test fun cardPaymentsAndNoticesAreNotMovements() {
        assertEquals(null, movement("신한카드", "신한체크승인 홍*동 5,600원 12/08 09:41 스타벅스 잔액 100,000원"))
        assertEquals(null, movement("KB스타뱅킹", "자동이체 출금 예정 30,000원 12/10 잔액 부족"))
        assertEquals(null, movement("우리WON뱅킹 입출금알림", "[출금] 이체 취소 50,000원 1002-343-325***계좌"))
        assertEquals(null, movement("카카오톡", "5만원 입금해 줄게"))
        assertEquals(null, movement("입출금 안내", "잔액 110,627원"))
        assertEquals(null, movement("KB국민카드", "KB국민카드1234승인\n홍*동님\n5,600원 일시불\n12/08 09:41\n스타벅스강남R\n누적1,234,000원"))
    }
}
