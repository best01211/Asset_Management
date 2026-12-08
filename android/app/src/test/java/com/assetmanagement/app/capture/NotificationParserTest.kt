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
}
