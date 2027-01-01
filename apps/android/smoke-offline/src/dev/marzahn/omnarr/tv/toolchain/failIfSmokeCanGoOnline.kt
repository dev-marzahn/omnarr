package dev.marzahn.omnarr.tv.toolchain

import java.io.File
import org.jetbrains.amper.plugins.TaskAction

@TaskAction
fun failIfSmokeCanGoOnline(projectFolder: String, appModule: String) {
    val problems = waysOffTheDevice(mergeSmokeManifest(File(projectFolder), appModule))
    check(problems.isEmpty()) {
        "The smoke build could send requests off the device: ${problems.joinToString("; ")}."
    }
}

private fun mergeSmokeManifest(project: File, appModule: String): File {
    val task = "prepareAndroidSmoke"
    val merge = ProcessBuilder(project.resolve("kotlin").path, "task", ":$appModule:$task")
        .directory(project)
        .inheritIO()
        .start()
    check(merge.waitFor() == 0) { "The smoke build's manifest can't be merged. The reason is above." }
    return project.resolve("build/tasks/_${appModule}_$task/AndroidManifest.xml")
}
