package com.livekit.reactnative

import java.io.File

fun main(args: Array<String>) {
    val root = File(args[0])
    val store = BatchStore(File(root, "queue"), File(root, "purge"), 16, 4, 86400000)
    when (args[1]) {
        "put" -> store.put(args[2], args[3].toByteArray())
        "list" -> println(store.pending().joinToString(","))
        "read" -> println(store.read(args[2])?.decodeToString() ?: "-")
        "replace" -> println(store.replace(args[2], mapOf(
            args[3] to args[4].toByteArray(), args[5] to args[6].toByteArray(),
        )))
        "clear" -> println(store.clear())
        else -> error("Unknown cache test operation")
    }
}
