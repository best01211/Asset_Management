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
 * Apps the user linked to a card are queued for the server. Other apps that post something payment-like are
 * remembered by name so the user can link them in settings, and their payments wait on the phone until then.
 * Notification text never leaves the phone; only the amount, merchant and time read from it do.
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

        val event = NotificationUpload(
            device_event_id = eventId(sbn),
            source_package = sbn.packageName,
            received_at = OffsetDateTime.ofInstant(Instant.ofEpochMilli(sbn.postTime), ZoneOffset.ofHours(9))
                .withNano(0).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME),
            parsed = (result as? NotificationParser.Result.Parsed)?.let {
                NotificationUpload.Parsed(it.merchant, it.amount, it.occurredAt)
            },
            failure = (result as? NotificationParser.Result.Failed)?.code,
        )
        val digits = NotificationParser.cardDigits(title, text)
        val queue = EventQueue.get(this)

        val links = app.settings.cardLinks[sbn.packageName].orEmpty()
        if (links.isEmpty()) {
            // A hidden app stays off the link list, but its payments are still held in case it was hidden by mistake.
            if (app.settings.isHidden(sbn.packageName)) {
                queue.hold(event, digits)
                return
            }
            val label = runCatching {
                packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
            }.getOrDefault(sbn.packageName)
            app.settings.rememberApp(sbn.packageName, label, sbn.postTime)
            // Kept on the phone until the user links this app to a card in settings, then sent with that card.
            queue.hold(event, digits)
            return
        }

        // Several cards in one app: the card ending the notification shows. When it cannot tell, the event is
        // still sent, as ambiguous_payment, so it waits in the web recovery list for the user to pick the card.
        queue.add(withCard(event, links, digits))
        SyncWorker.enqueue(this)
    }

    /** Stable across retries and app restarts: the same notification always gets the same id. */
    private fun eventId(sbn: StatusBarNotification): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("${sbn.packageName}|${sbn.key}|${sbn.postTime}".toByteArray())
        return "android:" + digest.joinToString("") { "%02x".format(it) }.take(40)
    }
}
