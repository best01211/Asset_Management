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

    /** Package name → card id. Only notifications from these apps are read. */
    var cardApps: Map<String, String>
        get() = prefs.getString("card_apps", null)?.let { Json.decodeFromString<Map<String, String>>(it) } ?: emptyMap()
        set(value) = prefs.edit().putString("card_apps", Json.encodeToString(value)).apply()

    /** Apps that posted something that looked like a payment, newest first, so the user can link them to a card. */
    var seenApps: List<SeenApp>
        get() = prefs.getString("seen_apps", null)?.let { Json.decodeFromString<List<SeenApp>>(it) } ?: emptyList()
        set(value) = prefs.edit().putString("seen_apps", Json.encodeToString(value.take(20))).apply()

    fun rememberApp(packageName: String, label: String, at: Long) {
        seenApps = listOf(SeenApp(packageName, label, at)) + seenApps.filter { it.packageName != packageName }
    }
}

@kotlinx.serialization.Serializable
data class SeenApp(val packageName: String, val label: String, val lastSeen: Long)
