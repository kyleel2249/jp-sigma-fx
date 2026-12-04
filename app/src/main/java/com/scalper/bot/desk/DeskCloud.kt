package com.scalper.bot.desk

import android.util.Log
import com.google.firebase.firestore.FirebaseFirestore
import com.scalper.bot.data.AuthRepository
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Optional backup of the desk state (agents, verified outcomes, events) to the signed-in user's own Firestore document, so a
 * reinstall or second device keeps weeks of results. Degrades to a no-op when Firebase is not configured or nobody is signed in.
 * Open paper trades stay local: they are short-lived and tied to this device's candles.
 */
object DeskCloud {
    private const val TAG = "DeskCloud"
    private const val MAX_CHARS = 900_000

    private fun doc() = AuthRepository.currentUserId?.takeIf { AuthRepository.isFirebaseConfigured }?.let {
        FirebaseFirestore.getInstance().collection("users").document(it).collection("deskState").document("current")
    }

    val available: Boolean get() = doc() != null

    suspend fun push(text: String, nowMs: Long): Boolean {
        val d = doc() ?: return false
        if (text.length > MAX_CHARS) return false
        return suspendCancellableCoroutine { cont ->
            d.set(mapOf("text" to text, "updatedMs" to nowMs)).addOnCompleteListener { t ->
                if (!t.isSuccessful) Log.w(TAG, "push failed", t.exception)
                if (cont.isActive) cont.resume(t.isSuccessful)
            }
        }
    }

    suspend fun pull(): String? {
        val d = doc() ?: return null
        return suspendCancellableCoroutine { cont ->
            d.get().addOnCompleteListener { t ->
                if (!t.isSuccessful) Log.w(TAG, "pull failed", t.exception)
                if (cont.isActive) cont.resume(if (t.isSuccessful) t.result?.getString("text") else null)
            }
        }
    }
}
