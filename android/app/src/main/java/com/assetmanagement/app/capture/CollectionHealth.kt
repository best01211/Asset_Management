package com.assetmanagement.app.capture

/**
 * Whether payment notifications are still being collected, as the home header shows it. The phone knows whether
 * notification access is on and the listener connected; the server knows when it last got a heartbeat and a
 * collected notification ([ServerStatus], from GET /api/mobile/collection-status).
 */
enum class CaptureBadge { COLLECTING, CONNECTING, QUIET, LOST, OFF }

/** The server's verdict, `status` of the collection status answer. */
object ServerStatus {
    const val OK = "ok"
    const val COLLECTOR_OFF = "collector_off"
    const val NO_NOTIFICATIONS = "no_notifications"
}

const val HOUR_MS = 60 * 60 * 1000L
/** No heartbeat, or no collected notification, for this long counts as stopped. The web uses the same day. */
const val STALE_MS = 24 * HOUR_MS

/**
 * What the phone sees comes first: it is current, and only the phone can say access is off. A heartbeat that is
 * late on the server is not shown here, since opening the app sends one; [sleptHours] tells that story instead.
 * A day without notifications is only [CaptureBadge.QUIET]: it is also what a day without card payments looks like.
 */
fun captureBadge(local: CaptureState, server: String?): CaptureBadge = when (local) {
    CaptureState.OFF -> CaptureBadge.OFF
    CaptureState.LOST -> CaptureBadge.LOST
    CaptureState.CONNECTING -> CaptureBadge.CONNECTING
    CaptureState.CONNECTED -> if (server == ServerStatus.NO_NOTIFICATIONS) CaptureBadge.QUIET else CaptureBadge.COLLECTING
}

/**
 * How long the app was asleep before [now], in whole hours, when it was long enough to have missed payments.
 * [lastAliveAt] is the last time any of the app's work ran (the half-hourly listener check, a heartbeat, a
 * notification); 0 means never, as on a new install.
 */
fun sleptHours(now: Long, lastAliveAt: Long): Int? {
    if (lastAliveAt <= 0 || now - lastAliveAt <= STALE_MS) return null
    return ((now - lastAliveAt) / HOUR_MS).toInt()
}

/** Heartbeats a notification or opening the app triggers are sent at most this often; the background job always sends. */
fun heartbeatDue(now: Long, lastSentAt: Long, minGapMs: Long): Boolean = lastSentAt <= 0 || now - lastSentAt >= minGapMs || now < lastSentAt

/** A sleep found is shown for three days, or until the user has seen the collection settings. */
const val SHOW_SLEPT_MS = 3 * 24 * HOUR_MS

fun sleptToShow(now: Long, hours: Int, foundAt: Long): Int? = hours.takeIf { it > 0 && now - foundAt in 0..SHOW_SLEPT_MS }

/** A server time such as `2026-12-19T05:02:00.123+00:00` as the user reads it, `12월 19일 14:02`; null if unreadable. */
fun shortTime(iso: String?, zone: java.time.ZoneId): String? = iso?.let {
    runCatching { java.time.OffsetDateTime.parse(it).atZoneSameInstant(zone) }.getOrNull()
}?.let { "${it.monthValue}월 ${it.dayOfMonth}일 %02d:%02d".format(it.hour, it.minute) }
