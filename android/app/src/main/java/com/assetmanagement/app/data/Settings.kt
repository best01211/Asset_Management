package com.assetmanagement.app.data

import android.content.Context
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** App settings on this phone: the daily summary time and which card each notifying app stands for. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var summaryEnabled: Boolean
        get() = prefs.getBoolean("summary_enabled", true)
        set(value) = prefs.edit().putBoolean("summary_enabled", value).apply()
    var summaryHour: Int
        get() = prefs.getInt("summary_hour", 21)
        set(value) = prefs.edit().putInt("summary_hour", value).apply()
    var summaryMinute: Int
        get() = prefs.getInt("summary_minute", 0)
        set(value) = prefs.edit().putInt("summary_minute", value).apply()

    /** When the user was last told that notifications are not being received; 0 once they are again. */
    var captureWarnedAt: Long
        get() = prefs.getLong("capture_warned_at", 0)
        set(value) = prefs.edit().putLong("capture_warned_at", value).apply()

    /** This phone's id in heartbeats, made once. Random, so it says nothing about the phone. */
    val deviceId: String
        get() = prefs.getString("device_id", null) ?: java.util.UUID.randomUUID().toString().also {
            prefs.edit().putString("device_id", it).apply()
        }

    /** The last time any of the app's work ran; a long gap means the phone had put the app to sleep. 0 means never. */
    var aliveAt: Long
        get() = prefs.getLong("alive_at", 0)
        set(value) = prefs.edit().putLong("alive_at", value).apply()

    /** When the server last took a heartbeat from this phone. */
    var heartbeatSentAt: Long
        get() = prefs.getLong("heartbeat_sent_at", 0)
        set(value) = prefs.edit().putLong("heartbeat_sent_at", value).apply()

    /** The last long sleep found and when it was found, shown on the home screen until the user looks; 0 when none. */
    var sleptHours: Int
        get() = prefs.getInt("slept_hours", 0)
        set(value) = prefs.edit().putInt("slept_hours", value).apply()
    var sleptFoundAt: Long
        get() = prefs.getLong("slept_found_at", 0)
        set(value) = prefs.edit().putLong("slept_found_at", value).apply()

    /**
     * Package name → the cards that app reports payments for. Only notifications from these apps are read.
     * An app with several cards (one card company, two cards) tells them apart by the last four digits.
     */
    var cardLinks: Map<String, List<CardLink>>
        get() = prefs.getString("card_links", null)?.let { Json.decodeFromString<Map<String, List<CardLink>>>(it) }
            // Earlier versions linked one card per app under "card_apps"; they carry over as one card each.
            ?: prefs.getString("card_apps", null)?.let { old ->
                Json.decodeFromString<Map<String, String>>(old).mapValues { (_, cardId) -> listOf(CardLink(cardId)) }
            }
            ?: emptyMap()
        set(value) = prefs.edit()
            .putString("card_links", Json.encodeToString(value.filterValues { it.isNotEmpty() }))
            .remove("card_apps")
            .apply()

    /**
     * Package name → the bank accounts that app reports deposits and withdrawals for. An app with several accounts
     * tells them apart by digits of the account number its notifications show.
     */
    var accountLinks: Map<String, List<AccountLink>>
        get() = prefs.getString("account_links", null)?.let { Json.decodeFromString<Map<String, List<AccountLink>>>(it) } ?: emptyMap()
        set(value) = prefs.edit().putString("account_links", Json.encodeToString(value.filterValues { it.isNotEmpty() })).apply()

    /** Apps that posted something that looked like a payment, newest first, so the user can link them to a card. */
    var seenApps: List<SeenApp>
        get() = prefs.getString("seen_apps", null)?.let { Json.decodeFromString<List<SeenApp>>(it) } ?: emptyList()
        set(value) = prefs.edit().putString("seen_apps", Json.encodeToString(value.take(20))).apply()

    fun rememberApp(packageName: String, label: String, at: Long) {
        seenApps = listOf(SeenApp(packageName, label, at)) + seenApps.filter { it.packageName != packageName }
    }

    /**
     * Apps the user took off the link list because they are not card apps (a messenger, a shopping app).
     * Kept apart, with their names, so a mistake can be undone from the hidden list.
     */
    var hiddenApps: List<SeenApp>
        get() = prefs.getString("hidden_apps", null)?.let { Json.decodeFromString<List<SeenApp>>(it) } ?: emptyList()
        set(value) = prefs.edit().putString("hidden_apps", Json.encodeToString(value)).apply()

    fun isHidden(packageName: String) = hiddenApps.any { it.packageName == packageName }

    fun hideApp(app: SeenApp) {
        hiddenApps = listOf(app) + hiddenApps.filter { it.packageName != app.packageName }
        seenApps = seenApps.filter { it.packageName != app.packageName }
    }

    /** Puts a hidden app back on the link list. */
    fun showApp(packageName: String) {
        val app = hiddenApps.firstOrNull { it.packageName == packageName } ?: return
        hiddenApps = hiddenApps.filter { it.packageName != packageName }
        seenApps = listOf(app) + seenApps.filter { it.packageName != packageName }
    }
}

/** A card an app reports payments for, and the last four digits its notifications show (null when not entered). */
@kotlinx.serialization.Serializable
data class CardLink(val cardId: String, val last4: String? = null)

/**
 * A bank account an app reports deposits and withdrawals for, and digits of the account number its notifications
 * show, such as 7298 from 입출금(7298) or 325 from 1002-343-325*** (null when not entered).
 */
@kotlinx.serialization.Serializable
data class AccountLink(val accountId: String, val digits: String? = null)

@kotlinx.serialization.Serializable
data class SeenApp(val packageName: String, val label: String, val lastSeen: Long)
