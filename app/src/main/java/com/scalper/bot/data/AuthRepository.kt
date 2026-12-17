package com.scalper.bot.data

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseNetworkException
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthException
import com.google.firebase.auth.FirebaseAuthInvalidUserException
import com.google.firebase.auth.FirebaseUser
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/** Firebase Authentication wrapper that degrades gracefully when google-services.json is absent. */
object AuthRepository {
    @Volatile private var appContext: Context? = null
    @Volatile private var listenerAttached = false

    private val _status = MutableStateFlow(AuthStatus())

    /** Observable account state. The UI shows it on every tab, so a missing or failing sign-in is never silent. */
    val status: StateFlow<AuthStatus> = _status.asStateFlow()

    private val main = Handler(Looper.getMainLooper())
    private var retryAttempt = 0
    private val retryRunnable = Runnable { ensureSignedIn() }

    fun init(context: Context) {
        appContext = context.applicationContext
        val a = auth()
        if (a == null) {
            _status.value = AuthStatus(AuthPhase.NOT_CONFIGURED, message = "Firebase is not configured (missing google-services.json).")
            return
        }
        if (!listenerAttached) {
            listenerAttached = true
            // Fires now and on every later change (sign-in, sign-out, token invalidation), so the UI follows the real session.
            a.addAuthStateListener { fa -> onUserChanged(fa.currentUser) }
        }
        // Keep one account open on this device so the app can always trade. Firebase persists the session across
        // restarts; this only creates a session when none exists (an existing email session is never replaced).
        ensureSignedIn()
    }

    val isFirebaseConfigured: Boolean
        get() = appContext?.let { FirebaseApp.getApps(it).isNotEmpty() } ?: false

    private fun auth(): FirebaseAuth? = if (isFirebaseConfigured) FirebaseAuth.getInstance() else null

    val currentUserId: String? get() = auth()?.currentUser?.uid

    private fun publish(user: FirebaseUser) {
        retryAttempt = 0
        main.removeCallbacks(retryRunnable)
        _status.value = AuthStatus(AuthPhase.SIGNED_IN, uid = user.uid, anonymous = user.isAnonymous, email = user.email)
    }

    private fun onUserChanged(user: FirebaseUser?) {
        if (user != null) {
            publish(user)
        } else if (_status.value.phase == AuthPhase.SIGNED_IN) {
            _status.value = AuthStatus(AuthPhase.SIGNING_IN)
        }
    }

    private fun fail(error: Exception) {
        val code = when (error) {
            is FirebaseAuthException -> error.errorCode
            is FirebaseNetworkException -> "NETWORK"
            else -> null
        }
        val delaySeconds = minOf(60, 5 shl minOf(retryAttempt, 4))
        retryAttempt++
        _status.value = AuthStatus(AuthPhase.FAILED, message = AuthFailure.explain(code, error.message), retryInSeconds = delaySeconds)
        main.removeCallbacks(retryRunnable)
        main.postDelayed(retryRunnable, delaySeconds * 1000L)
    }

    /** Manual retry from the account strip: skips the wait and tries again immediately. */
    fun retryNow() {
        retryAttempt = 0
        main.removeCallbacks(retryRunnable)
        ensureSignedIn()
    }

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
     * console (Authentication > Sign-in method); otherwise the callback gets the failure, [status] says why, and the
     * attempt repeats with a growing delay until it works. Live access is then decided by the backend's
     * LIVE_TRADING_UIDS (`*` = any signed-in account).
     */
    fun ensureSignedIn(onDone: (Result<String>) -> Unit = {}) {
        val a = auth()
        if (a == null) {
            val error = IllegalStateException("Firebase is not configured (missing google-services.json).")
            _status.value = AuthStatus(AuthPhase.NOT_CONFIGURED, message = error.message)
            return onDone(Result.failure(error))
        }
        a.currentUser?.let { user ->
            publish(user)
            return onDone(Result.success(user.uid))
        }
        // One anonymous sign-in at a time: concurrent callers share it, so a single account is opened, never several.
        val start = synchronized(pendingSignIn) { pendingSignIn.add(onDone); pendingSignIn.size == 1 }
        if (!start) return
        _status.value = AuthStatus(AuthPhase.SIGNING_IN)
        a.signInAnonymously().addOnCompleteListener { t ->
            val user = if (t.isSuccessful) t.result?.user else null
            val outcome: Result<String> = if (user != null) {
                publish(user)
                Result.success(user.uid)
            } else {
                val error = t.exception ?: IllegalStateException("Anonymous sign-in failed")
                fail(error)
                Result.failure(error)
            }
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
