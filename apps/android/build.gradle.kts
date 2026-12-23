plugins {
    id("conventions.android-app") apply false
    id("conventions.android-smoke") apply false
    id("conventions.android-smoke-test") apply false
    id("conventions.affected-check")
}

tasks.wrapper {
    gradleVersion = conventions.versions.gradle.get()
}
