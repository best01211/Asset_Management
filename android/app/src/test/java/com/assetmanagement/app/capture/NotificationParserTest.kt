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

    private fun movement(title: String?, text: String?) = NotificationParser.movement(title, text, posted)

    @Test fun bankDepositNamesItsAccountEnding() {
        // 입출금 is the kind of notice; the title says which way the money went.
        assertEquals(
            NotificationParser.Movement("in", 50000, "홍길동", "2026-12-08T09:30:00+09:00", "7298"),
            movement("입금", "50,000원 홍길동 입출금(7298) 12.08 09:30 잔액 110,627원"),
        )
    }

    @Test fun bankWithdrawalWithMaskedAccountNumber() {
        assertEquals(
            NotificationParser.Movement("out", 50000, "토스 홍길동", "2026-12-08T09:30:00+09:00", "1002343325"),
            movement("우리WON뱅킹 입출금알림", "[출금] 토스 홍길동 50,000원 1002-343-325***계좌 12/08 09:30:12 잔액 3,000원"),
        )
        // Cut short on the lock screen, it still has what is needed.
        assertEquals("out", movement("우리WON뱅킹 입출금알림", "[출금] 토스 홍길동 50,000원 1002-343-325***계좌 12/08 09:30:…")?.direction)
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
