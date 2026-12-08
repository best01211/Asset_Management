package com.assetmanagement.app.capture

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.NotificationUpload
import java.security.MessageDigest
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Receives every notification the phone shows and keeps only payment notifications.
 * Apps the user linked to a card are queued for the server; other apps that post something payment-like
 * are only remembered by name so the user can link them in settings. Notification text never leaves the phone.
 */
class PaymentNotificationService : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName || sbn.isOngoing) return
        val app = AssetApp.instance
        if (!app.auth.signedIn) return
        val extras = sbn.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()
        val result = NotificationParser.parse(title, text, sbn.postTime)
        if (result is NotificationParser.Result.Ignore) return

        val cardId = app.settings.cardApps[sbn.packageName]
        if (cardId == null) {
            val label = runCatching {
                packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
            }.getOrDefault(sbn.packageName)
            app.settings.rememberApp(sbn.packageName, label, sbn.postTime)
            return
        }

        val event = NotificationUpload(
            device_event_id = eventId(sbn),
            source_package = sbn.packageName,
            received_at = OffsetDateTime.ofInstant(Instant.ofEpochMilli(sbn.postTime), ZoneOffset.ofHours(9))
                .withNano(0).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME),
            card_id = cardId,
            parsed = (result as? NotificationParser.Result.Parsed)?.let {
                NotificationUpload.Parsed(it.merchant, it.amount, it.occurredAt)
            },
            failure = (result as? NotificationParser.Result.Failed)?.code,
        )
        EventQueue.get(this).add(event)
        SyncWorker.enqueue(this)
    }

    /** Stable across retries and app restarts: the same notification always gets the same id. */
    private fun eventId(sbn: StatusBarNotification): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("${sbn.packageName}|${sbn.key}|${sbn.postTime}".toByteArray())
        return "android:" + digest.joinToString("") { "%02x".format(it) }.take(40)
    }
}
