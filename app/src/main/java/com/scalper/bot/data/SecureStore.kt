package com.scalper.bot.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** AES-256-GCM credential vault using a non-exportable Android Keystore key. */
class SecureStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("venue_vault_v2", Context.MODE_PRIVATE)
    @Volatile var lastError: String? = null
        private set

    val isAvailable: Boolean
        get() = try { key(); true } catch (_: Exception) { false }

    @Synchronized
    fun save(venue: String, key: String, secret: String, extra: String): Boolean {
        lastError = null
        val v = venue.trim().lowercase()
        val cleanKey = key.trim()
        val cleanSecret = secret.trim()
        if (cleanKey.isBlank() || cleanSecret.isBlank()) {
            lastError = "Enter the required API key/login and secret/password."
            return false
        }
        if ((v == "bitget" || v == "mt5") && extra.isBlank()) {
            lastError = if (v == "bitget") "Enter your Bitget API passphrase." else "Enter your MT5 bridge endpoint."
            return false
        }
        return try {
            val k = key()
            val editor = prefs.edit()
                .putString("$v.key", encrypt(k, v, "key", cleanKey))
                .putString("$v.secret", encrypt(k, v, "secret", cleanSecret))
                .putString("$v.extra", encrypt(k, v, "extra", extra.trim()))
            if (!editor.commit()) {
                lastError = "Android could not save the encrypted credentials. Check device storage and try again."
                false
            } else {
                val savedKey = prefs.getString("$v.key", null) ?: ""
                val savedSecret = prefs.getString("$v.secret", null) ?: ""
                val verified = decrypt(k, v, "key", savedKey) == cleanKey &&
                    decrypt(k, v, "secret", savedSecret) == cleanSecret
                if (!verified) {
                    lastError = "Credential verification failed after saving."
                    false
                } else true
            }
        } catch (e: Exception) {
            lastError = "Secure storage failed (${e.javaClass.simpleName}). No plaintext copy was saved."
            false
        }
    }

    fun has(venue: String): Boolean {
        val v = venue.trim().lowercase()
        return try {
            val k = key()
            val a = prefs.getString("$v.key", null) ?: return false
            val b = prefs.getString("$v.secret", null) ?: return false
            decrypt(k, v, "key", a).isNotBlank() && decrypt(k, v, "secret", b).isNotBlank()
        } catch (_: Exception) { false }
    }

    fun maskedKey(venue: String): String? {
        val v = venue.trim().lowercase()
        return try {
            val encrypted = prefs.getString("$v.key", null) ?: return null
            val value = decrypt(key(), v, "key", encrypted)
            if (value.length <= 4) "••••" else "••••" + value.takeLast(4)
        } catch (_: Exception) { null }
    }

    /** Internal integration accessor. Never log or display the returned secrets. */
    fun credentials(venue: String): VenueCredentials? {
        val v = venue.trim().lowercase()
        return try {
            val k = key()
            val apiKey = prefs.getString("$v.key", null)?.let { decrypt(k, v, "key", it) } ?: return null
            val secret = prefs.getString("$v.secret", null)?.let { decrypt(k, v, "secret", it) } ?: return null
            val extra = prefs.getString("$v.extra", null)?.let { decrypt(k, v, "extra", it) }.orEmpty()
            if (apiKey.isBlank() || secret.isBlank()) null else VenueCredentials(apiKey, secret, extra)
        } catch (_: Exception) { null }
    }

    fun clear(venue: String): Boolean {
        val v = venue.trim().lowercase()
        return prefs.edit().remove("$v.key").remove("$v.secret").remove("$v.extra").commit()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    private fun encrypt(key: SecretKey, venue: String, field: String, value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD("$venue:$field:v2".toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    private fun decrypt(key: SecretKey, venue: String, field: String, value: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > IV_BYTES) { "Invalid encrypted credential" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, IV_BYTES)))
        cipher.updateAAD("$venue:$field:v2".toByteArray(Charsets.UTF_8))
        return cipher.doFinal(bytes.copyOfRange(IV_BYTES, bytes.size)).toString(Charsets.UTF_8)
    }

    companion object {
        private const val KEY_ALIAS = "jp_sigma_fx_api_vault_v2"
        private const val IV_BYTES = 12
    }
}

data class VenueCredentials(val apiKey: String, val secret: String, val extra: String)
