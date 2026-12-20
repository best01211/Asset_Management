package com.assetmanagement.app.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class CollectionHealthTest {
    private val now = 1_800_000_000_000L

    @Test fun phoneStateComesBeforeTheServer() {
        assertEquals(CaptureBadge.OFF, captureBadge(CaptureState.OFF, ServerStatus.OK))
        assertEquals(CaptureBadge.LOST, captureBadge(CaptureState.LOST, ServerStatus.NO_NOTIFICATIONS))
        assertEquals(CaptureBadge.CONNECTING, captureBadge(CaptureState.CONNECTING, ServerStatus.NO_NOTIFICATIONS))
    }

    @Test fun connectedFollowsTheServer() {
        assertEquals(CaptureBadge.COLLECTING, captureBadge(CaptureState.CONNECTED, null))
        assertEquals(CaptureBadge.COLLECTING, captureBadge(CaptureState.CONNECTED, ServerStatus.OK))
        assertEquals(CaptureBadge.QUIET, captureBadge(CaptureState.CONNECTED, ServerStatus.NO_NOTIFICATIONS))
        // Opening the app has just sent a heartbeat; a late one is told by the sleep warning instead.
        assertEquals(CaptureBadge.COLLECTING, captureBadge(CaptureState.CONNECTED, ServerStatus.COLLECTOR_OFF))
        assertEquals(CaptureBadge.COLLECTING, captureBadge(CaptureState.CONNECTED, "something_new"))
    }

    @Test fun aSleepIsMoreThanADay() {
        assertNull(sleptHours(now, 0))
        assertNull(sleptHours(now, now - 30 * 60 * 1000L))
        assertNull(sleptHours(now, now - STALE_MS))
        assertEquals(24, sleptHours(now, now - STALE_MS - 1))
        assertEquals(31, sleptHours(now, now - 31 * HOUR_MS - 59 * 60 * 1000L))
        assertNull(sleptHours(now, now + HOUR_MS))
    }

    @Test fun aSleepIsShownForThreeDays() {
        assertEquals(31, sleptToShow(now, 31, now))
        assertEquals(31, sleptToShow(now, 31, now - SHOW_SLEPT_MS))
        assertNull(sleptToShow(now, 31, now - SHOW_SLEPT_MS - 1))
        assertNull(sleptToShow(now, 0, now))
        // A clock set back does not keep it forever.
        assertNull(sleptToShow(now, 31, now + HOUR_MS))
    }

    @Test fun heartbeatsAreNotSentTooOften() {
        assertTrue(heartbeatDue(now, 0, HOUR_MS))
        assertFalse(heartbeatDue(now, now - 59 * 60 * 1000L, HOUR_MS))
        assertTrue(heartbeatDue(now, now - HOUR_MS, HOUR_MS))
        // A clock set back must not stop heartbeats until it catches up.
        assertTrue(heartbeatDue(now, now + 5 * HOUR_MS, HOUR_MS))
    }

    @Test fun serverTimesReadInTheUsersZone() {
        val seoul = ZoneId.of("Asia/Seoul")
        assertEquals("12월 19일 14:02", shortTime("2026-12-19T05:02:00.123456+00:00", seoul))
        assertEquals("1월 1일 08:05", shortTime("2026-12-31T23:05:00Z", seoul))
        assertNull(shortTime(null, seoul))
        assertNull(shortTime("yesterday", seoul))
    }
}
