package com.scalper.bot.data

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/** Firebase Authentication wrapper that degrades gracefully when google-services.json is absent. */
object AuthRepository {
    @Volatile private var appContext: Context? = null

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    val isFirebaseConfigured: Boolean
        get() = appContext?.let { FirebaseApp.getApps(it).isNotEmpty() } ?: false

    private fun auth(): FirebaseAuth? = if (isFirebaseConfigured) FirebaseAuth.getInstance() else null

    val currentUserId: String? get() = auth()?.currentUser?.uid

    suspend fun signInWithEmail(email: String, password: String): Result<String> {
        val a = auth() ?: return Result.failure(IllegalStateException("Firebase is not configured (missing google-services.json)."))
        return suspendCancellableCoroutine { cont ->
            a.signInWithEmailAndPassword(email.trim(), password).addOnCompleteListener { t ->
                if (!cont.isActive) return@addOnCompleteListener
                val uid = t.result?.user?.uid
                cont.resume(if (t.isSuccessful && uid != null) Result.success(uid) else Result.failure(t.exception ?: IllegalStateException("Sign-in failed")))
            }
        }
    }

    fun signOut() {
        auth()?.signOut()
    }

    /** Fresh Firebase ID token for the backend's Authorization header, or null when signed out. */
    suspend fun idToken(): String? {
        val user = auth()?.currentUser ?: return null
        return suspendCancellableCoroutine { cont ->
            user.getIdToken(false).addOnCompleteListener { t ->
                if (cont.isActive) cont.resume(if (t.isSuccessful) t.result?.token else null)
            }
        }
    }
}
