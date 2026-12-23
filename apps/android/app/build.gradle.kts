import com.android.build.api.artifact.SingleArtifact
import org.gradle.api.GradleException
import org.w3c.dom.Element
import java.util.zip.ZipFile
import javax.xml.parsers.DocumentBuilderFactory

plugins {
    id("conventions.android-app")
    id("conventions.android-smoke")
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

android {
    namespace = "dev.marzahn.omnarr.tv"

    defaultConfig {
        applicationId = "dev.marzahn.omnarr.tv"
        minSdk = 24
        targetSdk = 35
        versionCode = versionCodeFromSemver(appVersionName)
        versionName = appVersionName
    }

    buildTypes {
        release {
            proguardFiles("proguard-rules.pro")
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

detekt {
    parallel = false
}

tasks.named { it == "packageRelease" }.configureEach {
    dependsOn("lintRelease")
}

abstract class CheckManifestKeepsAppOffline : DefaultTask() {
    @get:InputFile
    abstract val mergedManifest: RegularFileProperty

    @TaskAction
    fun check() {
        val manifest = DocumentBuilderFactory.newInstance()
            .apply { isNamespaceAware = true }
            .newDocumentBuilder()
            .parse(mergedManifest.get().asFile)
            .documentElement
        val permissions = manifest.children("uses-permission") + manifest.children("uses-permission-sdk-23")
        val metaData = manifest.children("application")
            .flatMap { it.children("meta-data") }
            .associate { it.androidAttribute("name") to it.androidAttribute("value") }

        val problems = buildList {
            if (permissions.any { it.androidAttribute("name") == "android.permission.INTERNET" }) {
                add("it holds the INTERNET permission")
            }
            WEB_VIEW_OFFLINE_SETTINGS.forEach { (name, required) ->
                val actual = metaData[name]
                if (actual != required) add("$name is ${actual ?: "missing"}, not $required")
            }
        }
        if (problems.isNotEmpty()) {
            throw GradleException("The smoke build could send requests off the device: ${problems.joinToString("; ")}.")
        }
    }

    private fun Element.children(tag: String): List<Element> =
        (0 until childNodes.length).map(childNodes::item).filterIsInstance<Element>().filter { it.tagName == tag }

    private fun Element.androidAttribute(name: String): String =
        getAttributeNS("http://schemas.android.com/apk/res/android", name)

    private companion object {
        val WEB_VIEW_OFFLINE_SETTINGS = mapOf(
            "android.webkit.WebView.EnableSafeBrowsing" to "false",
            "android.webkit.WebView.MetricsOptOut" to "true",
        )
    }
}

abstract class CheckFakeServerInApk : DefaultTask() {
    @get:InputDirectory
    abstract val apkDirectory: DirectoryProperty

    @get:Input
    abstract val fakeServerExpected: Property<Boolean>

    @TaskAction
    fun check() {
        val apk = apkDirectory.get().asFile.listFiles().orEmpty().single { it.extension == "apk" }
        val traces = ZipFile(apk).use { zip ->
            zip.entries().asSequence()
                .filter { entry ->
                    val content = zip.getInputStream(entry).use { it.readBytes() }.toString(Charsets.ISO_8859_1)
                    FAKE_SERVER_MARKER in entry.name || FAKE_SERVER_MARKER in content
                }
                .map { it.name }
                .toList()
        }
        if (traces.isNotEmpty() != fakeServerExpected.get()) {
            throw GradleException(
                if (traces.isEmpty()) {
                    "${apk.name} has no \"$FAKE_SERVER_MARKER\", so the same search can't prove the release free of it."
                } else {
                    "${apk.name} holds the smoke build's fake server: ${traces.joinToString()}"
                },
            )
        }
    }

    private companion object {
        const val FAKE_SERVER_MARKER = "fake-server"
    }
}

androidComponents {
    onVariants(selector().withBuildType("smoke")) { smoke ->
        val checkSmokeOffline = tasks.register<CheckManifestKeepsAppOffline>("checkSmokeOffline") {
            mergedManifest = smoke.artifacts.get(SingleArtifact.MERGED_MANIFEST)
        }
        tasks.named { it in setOf("check", "fastCheck", "packageSmoke") }.configureEach { dependsOn(checkSmokeOffline) }
    }
    mapOf("release" to false, "smoke" to true).forEach { (buildType, expected) ->
        onVariants(selector().withBuildType(buildType)) { variant ->
            val suffix = buildType.replaceFirstChar(Char::uppercase)
            val checkFakeServer = tasks.register<CheckFakeServerInApk>("checkFakeServerIn$suffix") {
                apkDirectory = variant.artifacts.get(SingleArtifact.APK)
                fakeServerExpected = expected
            }
            tasks.named { it == "package$suffix" }.configureEach { finalizedBy(checkFakeServer) }
        }
    }
}

dependencies {
    testImplementation(libs.junit4)
}
