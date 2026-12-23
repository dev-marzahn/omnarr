plugins {
    id("conventions.android-smoke-test")
}

android {
    namespace = "dev.marzahn.omnarr.tv.walk"
    targetProjectPath = ":app"
}

dependencies {
    implementation(conventions.androidx.test.ext.junit)
    implementation(conventions.androidx.test.runner)
    implementation(conventions.androidx.test.uiautomator)
}
