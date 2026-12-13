plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Firebase is activated only when a real google-services.json is supplied
// (download it from the Firebase console and place it at app/google-services.json).
// Without it the app still builds and runs; auth/sync features report "not configured".
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

android {
    namespace = "com.scalper.bot"
    compileSdk = 35

    defaultConfig {
        // Installed package name; must match app/google-services.json. The Kotlin packages keep the namespace above.
        applicationId = "com.jpsigmafx.app"
        minSdk = 26
        targetSdk = 35
        versionCode = (project.findProperty("APP_VERSION_CODE") as String?)?.toIntOrNull() ?: 2
        versionName = (project.findProperty("APP_VERSION_NAME") as String?) ?: "1.1.0"

        // Cloudflare Pages origin that hosts /api/* (project "jp-bots" -> https://jp-bots.pages.dev).
        // Override with -PBACKEND_BASE_URL=... (CI passes the BACKEND_BASE_URL repository variable, which may be empty;
        // a blank value falls back to the default so the app never ships without a backend).
        val backendUrl = (project.findProperty("BACKEND_BASE_URL") as String?)?.trim()?.trimEnd('/')
            ?.takeIf { it.isNotEmpty() } ?: "https://jp-bots.pages.dev"
        buildConfigField("String", "BACKEND_BASE_URL", "\"$backendUrl\"")
    }

    signingConfigs {
        val releaseKeystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.takeIf { file(it).isFile }
        if (!releaseKeystorePath.isNullOrBlank()) {
            create("release") {
                storeFile = file(releaseKeystorePath)
                storePassword = System.getenv("ANDROID_STORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            if (System.getenv("ANDROID_KEYSTORE_PATH")?.let { file(it).isFile } == true) {
                signingConfig = signingConfigs.getByName("release")
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.14"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation(platform("androidx.compose:compose-bom:2024.09.03"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    // Firebase (client SDKs; initialised only when google-services.json is present)
    implementation(platform("com.google.firebase:firebase-bom:33.4.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
}
