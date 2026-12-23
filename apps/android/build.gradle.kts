plugins {
    id("conventions.android-app") apply false
    id("conventions.android-smoke") apply false
    id("conventions.android-smoke-test") apply false
}

tasks.wrapper {
    gradleVersion = conventions.versions.gradle.get()
}
