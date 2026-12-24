pluginManagement {
    repositories {
        exclusiveContent {
            forRepository {
                maven(
                    if (providers.gradleProperty("conventionsRepo").orNull == "jitpack") {
                        "https://jitpack.io"
                    } else {
                        "https://dev-marzahn.github.io/conventions/maven"
                    },
                )
            }
            filter { includeGroup("com.github.dev-marzahn.conventions") }
        }
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    resolutionStrategy {
        eachPlugin {
            if (requested.id.namespace == "conventions") {
                useModule("com.github.dev-marzahn.conventions:plugins:107.3.0")
            }
        }
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        exclusiveContent {
            forRepository {
                maven(
                    if (providers.gradleProperty("conventionsRepo").orNull == "jitpack") {
                        "https://jitpack.io"
                    } else {
                        "https://dev-marzahn.github.io/conventions/maven"
                    },
                )
            }
            filter { includeGroup("com.github.dev-marzahn.conventions") }
        }
        google()
        mavenCentral()
    }
    versionCatalogs {
        create("conventions") {
            from("com.github.dev-marzahn.conventions:catalog:107.3.0")
        }
    }
}

rootProject.name = "omnarr-tv"
include(":app")
include(":smoke-test")
