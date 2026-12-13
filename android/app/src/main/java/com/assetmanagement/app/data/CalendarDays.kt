package com.assetmanagement.app.data

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

/*
 * The Material calendar counts each day as midnight UTC. These turn a calendar day (picked in Seoul time) into that
 * number and back, so the day the person taps is the day saved, whatever the phone's time zone.
 */

fun calendarMillis(date: LocalDate): Long = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()

fun calendarDay(millis: Long): LocalDate = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()

/** Any day up to [today] (in Seoul), never a later one: an expense, income or transfer is never in the future. */
fun pickableDay(millis: Long, today: LocalDate): Boolean = !calendarDay(millis).isAfter(today)
