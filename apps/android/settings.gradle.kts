pluginManagement {
    repositories {
        maven("https://jitpack.io") {
            content { includeGroup("com.github.dev-marzahn.conventions") }
        }
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    resolutionStrategy {
        eachPlugin {
            if (requested.id.namespace == "conventions") {
                useModule("com.github.dev-marzahn.conventions:plugins:100.0.0")
            }
        }
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        maven("https://jitpack.io") {
            content { includeGroup("com.github.dev-marzahn.conventions") }
        }
    }
    versionCatalogs {
        create("conventions") {
            from("com.github.dev-marzahn.conventions:catalog:100.0.0")
        }
    }
}

rootProject.name = "omnarr-tv"
include(":app")
