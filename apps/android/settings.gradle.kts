pluginManagement {
    repositories {
        exclusiveContent {
            forRepository { maven("https://jitpack.io") }
            filter { includeGroup("com.github.dev-marzahn.conventions") }
        }
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    resolutionStrategy {
        eachPlugin {
            if (requested.id.namespace == "conventions") {
                useModule("com.github.dev-marzahn.conventions:plugins:100.1.2")
            }
        }
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        exclusiveContent {
            forRepository { maven("https://jitpack.io") }
            filter { includeGroup("com.github.dev-marzahn.conventions") }
        }
        google()
        mavenCentral()
    }
    versionCatalogs {
        create("conventions") {
            from("com.github.dev-marzahn.conventions:catalog:100.1.2")
        }
    }
}

rootProject.name = "omnarr-tv"
include(":app")
