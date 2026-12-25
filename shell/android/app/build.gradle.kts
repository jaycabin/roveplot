// 巡野 ROVEPLOT · 手机端空壳。
// 本地不构建；GitHub Actions 用 JDK 17 + Android SDK 35 构建 debug APK。
// 这是"构建链路空壳"，不是 docs/02 的生产实现：当前没有 HTTP/WSS/LiveKit、账号、地图或控制能力。
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "dev.roveplot.pilot"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.roveplot.pilot"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-shell"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui:1.7.6")
    implementation("androidx.compose.foundation:foundation:1.7.6")
    implementation("androidx.compose.material3:material3:1.3.1")
}
