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
 * Receives every notification the phone shows and keeps only payment notifications and bank deposits/withdrawals.
 * Apps the user linked to a card (payments) or an account (deposits and withdrawals) are queued for the server.
 * Other apps that post something payment-like are remembered by name so the user can link them in settings,
 * and their notifications wait on the phone until then.
 * Notification text never leaves the phone; only the amount, merchant or other party, and time read from it do.
 */
class PaymentNotificationService : NotificationListenerService() {
    /** Also reads what is still shown, since notifications posted while disconnected are never delivered later. */
    override fun onListenerConnected() {
        ListenerHealth.onConnected(this)
        val oldest = System.currentTimeMillis() - CATCH_UP_MS
        val shown = runCatching { activeNotifications }.getOrNull().orEmpty()
        val queued = shown.filter { it.postTime >= oldest }.sortedBy { it.postTime }
            .count { sbn -> runCatching { capture(sbn) }.getOrDefault(false) }
        if (queued > 0) SyncWorker.enqueue(this)
    }

    override fun onListenerDisconnected() = ListenerHealth.onDisconnected()

    override fun onDestroy() {
        ListenerHealth.onDisconnected()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (capture(sbn)) SyncWorker.enqueue(this)
        Heartbeat.onNotification(this)
    }

    /** Reads one notification. Returns whether an event is now ready to send. */
    private fun capture(sbn: StatusBarNotification): Boolean {
        if (sbn.packageName == packageName || sbn.isOngoing) return false
        val app = AssetApp.instance
        if (!app.auth.signedIn) return false
        val extras = sbn.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()
        val receivedAt = OffsetDateTime.ofInstant(Instant.ofEpochMilli(sbn.postTime), ZoneOffset.ofHours(9))
            .withNano(0).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        val queue = EventQueue.get(this)

        // Kept on the phone until the user links this app in settings, then sent with the card or account linked.
        // A hidden app stays off the link list, but its notifications are still held in case it was hidden by mistake.
        fun hold(event: NotificationUpload, digits: String?) {
            if (!app.settings.isHidden(sbn.packageName)) {
                val label = runCatching {
                    packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
                }.getOrDefault(sbn.packageName)
                app.settings.rememberApp(sbn.packageName, label, sbn.postTime)
            }
            queue.hold(event, digits)
        }

        // A bank deposit or withdrawal goes with an account, and waits on the server for the user to say what it was.
        NotificationParser.movement(title, text, sbn.postTime)?.let { m ->
            val event = NotificationUpload(
                device_event_id = eventId(sbn), source_package = sbn.packageName, received_at = receivedAt,
                movement = NotificationUpload.Movement(null, m.direction, m.amount, m.occurredAt, m.counterparty, m.balance),
            )
            val accounts = app.settings.accountLinks[sbn.packageName].orEmpty()
            if (accounts.isEmpty()) { hold(event, m.accountDigits); return false }
            return queue.add(withAccount(event, accounts, m.accountDigits))
        }

        val result = NotificationParser.parse(title, text, sbn.postTime)
        if (result is NotificationParser.Result.Ignore) return false

        val event = NotificationUpload(
            device_event_id = eventId(sbn),
            source_package = sbn.packageName,
            received_at = receivedAt,
            parsed = (result as? NotificationParser.Result.Parsed)?.let {
                NotificationUpload.Parsed(it.merchant, it.amount, it.occurredAt)
            },
            failure = (result as? NotificationParser.Result.Failed)?.code,
        )
        val digits = NotificationParser.cardDigits(title, text)

        val links = app.settings.cardLinks[sbn.packageName].orEmpty()
        if (links.isEmpty()) {
            hold(event, digits)
            return false
        }

        // Several cards in one app: the card ending the notification shows. When it cannot tell, the event is
        // still sent, as ambiguous_payment, so it waits in the web recovery list for the user to pick the card.
        return queue.add(withCard(event, links, digits))
    }

    /** Stable across retries and app restarts: the same notification always gets the same id. */
    private fun eventId(sbn: StatusBarNotification): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("${sbn.packageName}|${sbn.key}|${sbn.postTime}".toByteArray())
        return "android:" + digest.joinToString("") { "%02x".format(it) }.take(40)
    }

    companion object {
        private const val CATCH_UP_MS = 7 * 24 * 60 * 60 * 1000L
    }
}
