package com.assetmanagement.app.data

import android.content.Context

/** The Supabase session of the signed-in owner, kept in the app's private storage. */
class AuthStore(context: Context) {
    private val prefs = context.getSharedPreferences("auth", Context.MODE_PRIVATE)

    val signedIn: Boolean get() = refreshToken != null
    val accessToken: String? get() = prefs.getString("access", null)
    val refreshToken: String? get() = prefs.getString("refresh", null)
    val email: String? get() = prefs.getString("email", null)
    /** Seconds since the epoch at which the access token stops working. */
    val expiresAt: Long get() = prefs.getLong("expires_at", 0)

    fun save(session: Session, email: String? = null) {
        prefs.edit()
            .putString("access", session.access_token)
            .putString("refresh", session.refresh_token)
            .putLong("expires_at", System.currentTimeMillis() / 1000 + session.expires_in)
            .apply { if (email != null) putString("email", email) }
            .apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }
}
