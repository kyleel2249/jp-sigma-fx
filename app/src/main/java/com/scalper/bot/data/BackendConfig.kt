package com.scalper.bot.data

import com.scalper.bot.BuildConfig

/** Where the Cloudflare Pages Functions backend lives. Empty URL means the app runs in simulation mode. */
object BackendConfig {
    val baseUrl: String get() = BuildConfig.BACKEND_BASE_URL.trim().trimEnd('/')
    val isConfigured: Boolean get() = baseUrl.startsWith("https://")
}
