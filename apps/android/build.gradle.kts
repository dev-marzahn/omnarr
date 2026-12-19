plugins {
    id("conventions.android-app") apply false
}

tasks.wrapper {
    gradleVersion = conventions.versions.gradle.get()
}
