package com.scalper.bot.data

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthInvalidUserException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/** Firebase Authentication wrapper that degrades gracefully when google-services.json is absent. */
object AuthRepository {
    @Volatile private var appContext: Context? = null

    fun init(context: Context) {
        appContext = context.applicationContext
        // Keep one account open on this device so the app can always trade. Firebase persists the session across
        // restarts; this only creates a session when none exists (an existing email session is never replaced).
        ensureSignedIn()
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

    private val pendingSignIn = mutableListOf<(Result<String>) -> Unit>()

    /**
     * Opens an anonymous account when nobody is signed in. Requires Anonymous sign-in to be enabled in the Firebase
     * console (Authentication > Sign-in method); otherwise the callback gets the failure and the app stays signed out.
     * Live access is then decided by the backend's LIVE_TRADING_UIDS (`*` = any signed-in account).
     */
    fun ensureSignedIn(onDone: (Result<String>) -> Unit = {}) {
        val a = auth() ?: return onDone(Result.failure(IllegalStateException("Firebase is not configured (missing google-services.json).")))
        a.currentUser?.uid?.let { return onDone(Result.success(it)) }
        // One anonymous sign-in at a time: concurrent callers share it, so a single account is opened, never several.
        val start = synchronized(pendingSignIn) { pendingSignIn.add(onDone); pendingSignIn.size == 1 }
        if (!start) return
        a.signInAnonymously().addOnCompleteListener { t ->
            val uid = if (t.isSuccessful) t.result?.user?.uid else null
            val outcome = if (uid != null) Result.success(uid) else Result.failure(t.exception ?: IllegalStateException("Anonymous sign-in failed"))
            val waiting = synchronized(pendingSignIn) { pendingSignIn.toList().also { pendingSignIn.clear() } }
            waiting.forEach { it(outcome) }
        }
    }

    /** Explicit sign-out. The account is reopened on the next token request, so the app never stays signed out. */
    fun signOut() {
        auth()?.signOut()
        ensureSignedIn()
    }

    private suspend fun awaitSignedIn(): Boolean = suspendCancellableCoroutine { cont ->
        ensureSignedIn { r -> if (cont.isActive) cont.resume(r.isSuccess) }
    }

    /** Fresh Firebase ID token for the backend's Authorization header, or null when signed out. */
    suspend fun idToken(): String? {
        val a = auth() ?: return null
        if (a.currentUser == null && !awaitSignedIn()) return null
        val first = tokenResult(a) ?: return null
        first.getOrNull()?.let { return it }
        // Only an account that no longer exists or is disabled is replaced. A network failure keeps the same account
        // (and its per-user settings) and simply returns null so the caller retries.
        if (first.exceptionOrNull() is FirebaseAuthInvalidUserException) {
            a.signOut()
            if (awaitSignedIn()) return tokenResult(a)?.getOrNull()
        }
        return null
    }

    private suspend fun tokenResult(a: FirebaseAuth): Result<String>? {
        val user = a.currentUser ?: return null
        return suspendCancellableCoroutine { cont ->
            user.getIdToken(false).addOnCompleteListener { t ->
                val token = if (t.isSuccessful) t.result?.token else null
                if (cont.isActive) cont.resume(if (t.isSuccessful && token != null) Result.success(token) else Result.failure(t.exception ?: IllegalStateException("No ID token")))
            }
        }
    }
}
