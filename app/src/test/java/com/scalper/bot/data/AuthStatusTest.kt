package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AuthStatusTest {
    @Test fun disabledAnonymousProviderSaysWhereToEnableIt() {
        val text = AuthFailure.explain("ERROR_ADMIN_RESTRICTED_OPERATION", "This operation is restricted to administrators only.")
        assertTrue(text.contains("Anonymous"))
        assertTrue(text.contains("Sign-in method"))
    }

    @Test fun operationNotAllowedMessageIsRecognisedWithoutACode() {
        assertTrue(AuthFailure.explain(null, "OPERATION_NOT_ALLOWED").contains("Anonymous"))
    }

    @Test fun missingAuthSetupIsExplained() {
        assertTrue(AuthFailure.explain("ERROR_INTERNAL_ERROR", "An internal error has occurred. [ CONFIGURATION_NOT_FOUND ]").contains("Get started"))
    }

    @Test fun networkFailureIsExplained() {
        assertTrue(AuthFailure.explain("NETWORK", null).contains("connection"))
    }

    @Test fun blockedApiKeyIsExplained() {
        assertTrue(AuthFailure.explain(null, "Requests from this Android client application <empty> are blocked.").contains("com.scalper.bot"))
    }

    @Test fun unknownFailureFallsBackToTheRawMessage() {
        assertEquals("boom", AuthFailure.explain(null, "boom"))
        assertEquals("Unknown error", AuthFailure.explain(null, null))
    }

    @Test fun anonymousSessionIsLabelledAnonymous() {
        val s = AuthStatus(AuthPhase.SIGNED_IN, uid = "abcdef1234567890", anonymous = true)
        assertTrue(s.isSignedIn)
        assertTrue(s.summary().contains("anonymously"))
        assertTrue(s.summary().contains("abcdef…7890"))
    }

    @Test fun emailSessionShowsTheAddress() {
        val s = AuthStatus(AuthPhase.SIGNED_IN, uid = "u1", anonymous = false, email = "a@b.co")
        assertTrue(s.summary().contains("a@b.co"))
        assertFalse(s.summary().contains("anonymously"))
    }

    @Test fun failureShowsReasonAndAutomaticRetry() {
        val s = AuthStatus(AuthPhase.FAILED, message = "No connection", retryInSeconds = 5)
        assertFalse(s.isSignedIn)
        assertTrue(s.summary().contains("No connection"))
        assertTrue(s.summary().contains("retrying"))
    }

    @Test fun shortUidHandlesEdgeCases() {
        assertEquals("no id", AuthStatus.shortUid(null))
        assertEquals("no id", AuthStatus.shortUid(" "))
        assertEquals("short", AuthStatus.shortUid("short"))
    }
}
