package com.scalper.bot.data

/** Where the account stands right now. Pure data so it can be unit tested and observed from Compose. */
enum class AuthPhase { NOT_CONFIGURED, SIGNING_IN, SIGNED_IN, FAILED }

data class AuthStatus(
    val phase: AuthPhase = AuthPhase.SIGNING_IN,
    val uid: String? = null,
    val anonymous: Boolean = false,
    val email: String? = null,
    val message: String? = null,
    val retryInSeconds: Int? = null,
    /** True for the open-access session: no sign-in exists or is needed. */
    val local: Boolean = false
) {
    val isSignedIn: Boolean get() = phase == AuthPhase.SIGNED_IN

    /** One line for the always-visible account strip. */
    fun summary(): String = when {
        phase == AuthPhase.SIGNED_IN && local -> "Access: open · no sign-in required"
        else -> when (phase) {
            AuthPhase.NOT_CONFIGURED -> "Account: Firebase is not configured (add google-services.json)"
            AuthPhase.SIGNING_IN -> "Account: signing in…"
            AuthPhase.SIGNED_IN ->
                if (anonymous) "Account: signed in anonymously · ${shortUid(uid)}"
                else "Account: ${email ?: "signed in"} · ${shortUid(uid)}"
            AuthPhase.FAILED ->
                "Account: sign-in failed · ${message ?: "unknown error"}" +
                    (retryInSeconds?.let { " · retrying automatically" } ?: "")
        }
    }

    companion object {
        fun shortUid(uid: String?): String = when {
            uid.isNullOrBlank() -> "no id"
            uid.length <= 10 -> uid
            else -> uid.take(6) + "…" + uid.takeLast(4)
        }
    }
}

/** Turns Firebase error codes and messages into something that says what to change. */
object AuthFailure {
    fun explain(code: String?, message: String?): String {
        val text = message.orEmpty()
        return when {
            code == "ERROR_ADMIN_RESTRICTED_OPERATION" || code == "ERROR_OPERATION_NOT_ALLOWED" ||
                text.contains("ADMIN_ONLY_OPERATION", ignoreCase = true) || text.contains("OPERATION_NOT_ALLOWED", ignoreCase = true) ->
                "Anonymous sign-in is not enabled for this Firebase project. Firebase console > Authentication > Sign-in method > Anonymous > Enable."
            text.contains("CONFIGURATION_NOT_FOUND", ignoreCase = true) ->
                "Firebase Authentication is not set up for this project. Open Authentication in the Firebase console and press Get started."
            code == "NETWORK" || code == "ERROR_NETWORK_REQUEST_FAILED" ->
                "No connection to Firebase. Check the internet connection."
            code == "ERROR_TOO_MANY_REQUESTS" ->
                "Firebase is rate limiting this device. It will try again shortly."
            code == "ERROR_USER_DISABLED" ->
                "This account was disabled in the Firebase console."
            code == "ERROR_INVALID_API_KEY" || text.contains("API key not valid", ignoreCase = true) ->
                "The Firebase API key in google-services.json is not valid for this project."
            text.contains("are blocked", ignoreCase = true) || text.contains("API_KEY_ANDROID_APP_BLOCKED", ignoreCase = true) ||
                code == "ERROR_APP_NOT_AUTHORIZED" ->
                "The Firebase API key rejects this app. In Google Cloud > Credentials, allow package com.scalper.bot with this build's SHA-1, or remove the key restriction."
            text.isNotBlank() -> text
            code != null -> code
            else -> "Unknown error"
        }
    }
}
