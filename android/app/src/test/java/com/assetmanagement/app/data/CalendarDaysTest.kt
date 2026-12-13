package com.assetmanagement.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class CalendarDaysTest {
    private val today = LocalDate.of(2026, 12, 10)

    @Test fun aDayRoundTripsThroughTheCalendar() {
        listOf(LocalDate.of(2026, 1, 1), today, LocalDate.of(2024, 2, 29)).forEach {
            assertEquals(it, calendarDay(calendarMillis(it)))
        }
    }

    @Test fun todayAndEarlierDaysArePickable() {
        assertTrue(pickableDay(calendarMillis(today), today))
        assertTrue(pickableDay(calendarMillis(today.minusDays(1)), today))
        // Older than a week, such as the day of an expense being fixed.
        assertTrue(pickableDay(calendarMillis(LocalDate.of(2026, 10, 3)), today))
    }

    @Test fun laterDaysAreNot() {
        assertFalse(pickableDay(calendarMillis(today.plusDays(1)), today))
        assertFalse(pickableDay(calendarMillis(LocalDate.of(2027, 1, 1)), today))
    }
}
