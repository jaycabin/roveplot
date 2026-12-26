plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val offline = providers.gradleProperty("offlineDemo").orNull == "true"

android {
    namespace = "dev.roveplot.pilot"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.roveplot.pilot"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "0.2.0-pilot"
    }

    if (offline) {
        defaultConfig {
            applicationId = "dev.roveplot.pilot.demo"
            versionName = "0.2.1-demo"
            versionCode = 3
        }
        sourceSets.getByName("main") {
            manifest.srcFile("src/demo/AndroidManifest.xml")
            java.srcDir("src/demo/java")
            assets.srcDir("build/demoAssets")
        }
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
