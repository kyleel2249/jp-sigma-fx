package com.scalper.bot.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * Venue credentials encrypted at rest with an Android Keystore-backed master key.
 * Secrets are write-only from the UI: they can be saved, checked for presence, and deleted,
 * but never displayed again or logged.
 */
class SecureStore(context: Context) {
    private val prefs: SharedPreferences? = try {
        val masterKey = MasterKey.Builder(context.applicationContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context.applicationContext,
            "venue_vault",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    } catch (e: Exception) {
        null // keystore unavailable: refuse to store rather than fall back to plaintext
    }

    val isAvailable: Boolean get() = prefs != null

    fun save(venue: String, key: String, secret: String, extra: String): Boolean {
        val p = prefs ?: return false
        if (key.isBlank() || secret.isBlank()) return false
        return p.edit()
            .putString("$venue.key", key.trim())
            .putString("$venue.secret", secret.trim())
            .putString("$venue.extra", extra.trim())
            .commit()
    }

    fun has(venue: String): Boolean {
        val p = prefs ?: return false
        return !p.getString("$venue.key", null).isNullOrBlank() && !p.getString("$venue.secret", null).isNullOrBlank()
    }

    fun maskedKey(venue: String): String? {
        val k = prefs?.getString("$venue.key", null) ?: return null
        return if (k.length <= 4) "••••" else "••••" + k.takeLast(4)
    }

    fun clear(venue: String): Boolean =
        prefs?.edit()?.remove("$venue.key")?.remove("$venue.secret")?.remove("$venue.extra")?.commit() ?: false
}
