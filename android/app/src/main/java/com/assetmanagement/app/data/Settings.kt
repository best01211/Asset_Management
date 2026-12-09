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

@kotlinx.serialization.Serializable
data class SeenApp(val packageName: String, val label: String, val lastSeen: Long)
