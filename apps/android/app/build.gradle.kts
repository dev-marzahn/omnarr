import org.gradle.api.GradleException

plugins {
    id("conventions.android-app")
}

fun versionCodeFromSemver(version: String): Int {
    val match = Regex("""^(\d+)\.(\d+)\.(\d+)(?:-p(\d+)|\+\d+\.[0-9a-f]{7})?$""").matchEntire(version)
        ?: throw GradleException("Invalid omnarrVersion: $version")
    val major = match.groupValues[1].toInt()
    val minor = match.groupValues[2].toInt()
    val patch = match.groupValues[3].toInt()
    val base = major * 1_000_000 + minor * 10_000 + patch * 100
    if ('+' in version) return base + 101
    val pre = match.groupValues[4].toIntOrNull()?.coerceIn(1, 98) ?: 99
    return base + pre
}

val appVersionName = (project.findProperty("omnarrVersion") as String?)?.takeIf { it.isNotBlank() } ?: "0.0.0"
val releaseKeystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
val releaseKeystorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
val hasReleaseSigning = !releaseKeystorePath.isNullOrBlank() && !releaseKeystorePassword.isNullOrBlank()

gradle.taskGraph.whenReady {
    val buildingReleaseApk = allTasks.any { it.path == ":app:assembleRelease" || it.path == ":app:packageRelease" }
    if (buildingReleaseApk && !hasReleaseSigning) {
        throw GradleException("ANDROID_KEYSTORE_PATH and ANDROID_KEYSTORE_PASSWORD must be set to build a release APK.")
    }
}

android {
    namespace = "dev.marzahn.omnarr.tv"

    defaultConfig {
        applicationId = "dev.marzahn.omnarr.tv"
        minSdk = 24
        targetSdk = 35
        versionCode = versionCodeFromSemver(appVersionName)
        versionName = appVersionName
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseKeystorePath!!)
                storePassword = releaseKeystorePassword
                keyAlias = "omnarr-tv"
                keyPassword = releaseKeystorePassword
            }
        }
    }

    buildTypes {
        release {
            proguardFiles("proguard-rules.pro")
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        baseline = file("lint-baseline.xml")
        checkReleaseBuilds = false
    }
}

tasks.named { it == "packageRelease" }.configureEach {
    dependsOn("lintRelease")
}

dependencies {
    testImplementation(libs.junit4)
}
