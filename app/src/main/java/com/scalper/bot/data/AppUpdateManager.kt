package com.scalper.bot.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

object AppUpdateManager {
    private const val RELEASE_API = "https://api.github.com/repos/kyleel2249/jp-sigma-fx/releases?per_page=10"
    private const val APK_ASSET = "jp-sigma-fx.apk"
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(90, TimeUnit.SECONDS)
        .build()

    /** Downloads the published release APK and verifies GitHub's SHA-256 digest when supplied. */
    fun downloadLatest(context: Context): File {
        val releaseRequest = Request.Builder()
            .url(RELEASE_API)
            .header("Accept", "application/vnd.github+json")
            .header("User-Agent", "JP-SIGMA-FX-Android-Updater")
            .get().build()
        val releaseJson = http.newCall(releaseRequest).execute().use { response ->
            if (!response.isSuccessful) error("GitHub update check failed (HTTP ${response.code}).")
            response.body?.string() ?: error("GitHub returned an empty release response.")
        }
        val releases = JSONArray(releaseJson)
        var release: JSONObject? = null
        for (i in 0 until releases.length()) {
            val candidate = releases.optJSONObject(i) ?: continue
            if (!candidate.optBoolean("draft", false)) {
                release = candidate
                if (candidate.optString("tag_name") == "latest") break
            }
        }
        val selectedRelease = release ?: error("No published app release is available yet.")
        val assets = selectedRelease.optJSONArray("assets") ?: error("The latest release has no APK assets.")
        var asset: JSONObject? = null
        for (i in 0 until assets.length()) {
            val candidate = assets.optJSONObject(i) ?: continue
            if (candidate.optString("name") == APK_ASSET || candidate.optString("name") == "app-release.apk") {
                asset = candidate
                break
            }
        }
        val apkAsset = asset ?: error("The latest release does not contain $APK_ASSET.")
        val downloadUrl = apkAsset.optString("browser_download_url")
        require(downloadUrl.startsWith("https://github.com/") || downloadUrl.startsWith("https://objects.githubusercontent.com/")) {
            "The release APK download URL is not trusted."
        }
        val response = http.newCall(
            Request.Builder().url(downloadUrl).header("User-Agent", "JP-SIGMA-FX-Android-Updater").get().build()
        ).execute()
        val bytes = response.use {
            if (!it.isSuccessful) error("APK download failed (HTTP ${it.code}).")
            it.body?.bytes() ?: error("The APK download was empty.")
        }
        require(bytes.size > 1024 * 1024) { "The downloaded file is too small to be a valid APK." }

        val expectedDigest = apkAsset.optString("digest").removePrefix("sha256:")
        if (expectedDigest.isNotBlank()) {
            val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            require(actual.equals(expectedDigest, ignoreCase = true)) { "APK integrity check failed. The file was not installed." }
        }

        val dir = File(context.cacheDir, "app-updates").apply { mkdirs() }
        val apk = File(dir, "jp-sigma-fx-update.apk")
        apk.writeBytes(bytes)
        val archiveInfo = context.packageManager.getPackageArchiveInfo(apk.absolutePath, 0)
            ?: error("The downloaded file is not a readable Android package.")
        require(archiveInfo.packageName == context.packageName) {
            "The release belongs to a different app package and was rejected."
        }
        @Suppress("DEPRECATION")
        val installedInfo = context.packageManager.getPackageInfo(context.packageName, 0)
        val newVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) archiveInfo.longVersionCode else archiveInfo.versionCode.toLong()
        val installedVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) installedInfo.longVersionCode else installedInfo.versionCode.toLong()
        require(newVersion > installedVersion) {
            "This app is already up to date (installed version code $installedVersion)."
        }
        return apk
    }

    fun requestInstallPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()) return true
        val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}")
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        return false
    }

    fun install(context: Context, apk: File) {
        require(apk.exists() && apk.length() > 0) { "The update APK is missing." }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }
}
