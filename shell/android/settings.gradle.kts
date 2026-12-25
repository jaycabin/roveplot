// 巡野 ROVEPLOT · Android 空壳（shell）—— Gradle settings。
// 版本矩阵：Gradle 8.9 + AGP 8.7.3 + Kotlin 2.1.0 + Compose 插件 2.1.0 + JDK 17。
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "roveplot-pilot-shell"
include(":app")
