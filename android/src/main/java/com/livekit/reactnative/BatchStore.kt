package com.livekit.reactnative

import java.io.File
import java.io.FileNotFoundException
import java.io.IOException

/**
 * A directory of batches, mirroring the Rust core's `FileCache` so that a React Native app keeps
 * the caching semantics an iOS or Android app gets: a batch is written before the network is
 * tried, survives the process, and is removed only once the collector has taken it.
 *
 * Batch ids sort oldest-first as plain strings. File metadata supplies the size and age.
 * Writes go to a temporary name and are renamed into place, so a crash never leaves half a batch
 * readable. A batch larger than the byte budget returns its own id as evicted. Admitted batches
 * are pruned oldest-first according to the byte, count and age budgets.
 */
internal class BatchStore(
    private val directory: File,
    private val purgeMarker: File,
    private val maxBytes: Long,
    private val maxBatches: Int,
    private val maxAgeMillis: Long,
) {
    private companion object {
        val lock = Any()
    }

    init {
        synchronized(lock) {
            try {
                finishPurge()
                directory.listFiles { file -> file.name.endsWith(".tmp") }?.forEach { it.deleteRecursively() }
                prune()
            } catch (_: IOException) {
                // Retry unavailable storage on access.
            }
        }
    }

    /**
     * Stores a batch and returns the ids evicted to stay inside the budgets. Throws when the batch
     * could not be written, so a caller never believes a lost batch is stored.
     */
    @Throws(IOException::class)
    fun put(id: String, body: ByteArray): List<String> = synchronized(lock) {
        finishSplit()
        val destination = file(id) ?: throw IOException("invalid batch id")
        if (body.size > maxBytes) return listOf(id)
        // The system may clear cacheDir while the app is not running.
        directory.mkdirs()
        val temporary = File(directory, "$id.tmp")
        try {
            temporary.writeBytes(body)
            if (!temporary.renameTo(destination)) {
                throw IOException("could not commit batch")
            }
        } catch (error: Exception) {
            temporary.delete()
            throw error
        }
        prune()
    }

    private fun names(): List<String> = directory.list()?.toList()
        ?: if (directory.parentFile?.list()?.contains(directory.name) == false) emptyList()
        else throw IOException("cannot list telemetry cache")

    fun pending(): List<String> = synchronized(lock) {
        finishSplit()
        names().filterNot { it.endsWith(".tmp") || it == ".split" }.sorted()
    }

    fun read(id: String): ByteArray? = synchronized(lock) {
        finishSplit()
        val source = file(id) ?: throw IOException("invalid batch id")
        try {
            source.readBytes()
        } catch (error: FileNotFoundException) {
            // FileInputStream also throws this for permission failures.
            if (id in names()) throw error
            null
        }
    }

    fun remove(id: String): Unit = synchronized(lock) {
        finishSplit()
        val target = file(id) ?: throw IOException("invalid batch id")
        if (!target.delete() && id in names()) throw IOException("cannot remove telemetry batch")
    }

    /** The batch's file, or null for an id that would escape the directory. */
    private fun file(id: String): File? =
        if (id.isEmpty() || id == "." || id.contains('/') || id.contains("..") ||
            id == ".split" || id == ".split.tmp" || id == ".parent") null else File(directory, id)

    /** Record the purge outside the disposable cache before attempting any deletion. */
    fun clear(): Boolean = synchronized(lock) {
        try {
            purgeMarker.createNewFile()
        } catch (_: IOException) {
            // Even when the OS refuses the intent, attempt immediate deletion.
            return deleteQueue()
        }
        try {
            finishPurge()
            true
        } catch (_: IOException) {
            false
        }
    }

    private fun deleteQueue(): Boolean =
        directory.deleteRecursively() && directory.parentFile?.list()?.contains(directory.name) == false

    private fun finishPurge() {
        // File.exists() also returns false when the parent is inaccessible. Only a readable
        // directory without a marker proves this queue is eligible for replay.
        val entries = purgeMarker.parentFile?.list() ?: throw IOException("cannot check telemetry purge")
        if (purgeMarker.name !in entries) return
        if (!deleteQueue()) throw IOException("telemetry cache purge pending")
        if (!purgeMarker.delete()) throw IOException("cannot finish telemetry cache purge")
    }

    /** Commits the replacement parts together, without evicting any other owner's batches. */
    fun replace(id: String, parts: Map<String, ByteArray>): Boolean = synchronized(lock) {
        val staging = File(directory, ".split.tmp")
        try {
            finishSplit()
            val files = directory.listFiles()?.filterNot { it.name.endsWith(".tmp") } ?: return false
            if (file(id)?.isFile != true || parts.isEmpty() || files.size - 1 + parts.size > maxBatches) return false
            if (parts.keys.any { key -> key.endsWith(".tmp") || file(key)?.exists() != false }) return false
            val bytes = files.filterNot { it.name == id }.sumOf { it.length() } + parts.values.sumOf { it.size.toLong() }
            if (bytes > maxBytes) return false
            if (staging.exists() && !staging.deleteRecursively()) return false
            if (!staging.mkdir()) return false
            File(staging, ".parent").writeText(id)
            parts.forEach { (key, body) -> File(staging, key).writeBytes(body) }
            if (!staging.renameTo(File(directory, ".split"))) throw IOException("could not commit batch split")
        } catch (_: IOException) {
            staging.deleteRecursively()
            return false
        }
        // The rename committed the split. Complete interrupted moves before exposing the files.
        try {
            finishSplit()
        } catch (_: IOException) {
            // Every access retries the committed transaction.
        }
        true
    }

    private fun finishSplit() {
        finishPurge()
        val journal = File(directory, ".split")
        if (!journal.exists()) return
        val entries = journal.listFiles() ?: throw IOException("cannot read committed split")
        if (entries.none { it.name == ".parent" }) {
            // Eviction can remove the transaction metadata. Preserve it until the normal TTL.
            val modified = journal.lastModified()
            if (modified > 0 && modified < System.currentTimeMillis() - maxAgeMillis &&
                journal.deleteRecursively()) return
            throw IOException("missing split parent")
        }
        val parent = file(File(journal, ".parent").readText()) ?: throw IOException("invalid split parent")
        for (part in entries) {
            if (part.name == ".parent") continue
            val target = file(part.name) ?: throw IOException("invalid split part")
            if (!part.renameTo(target)) throw IOException("cannot install split part")
        }
        if (parent.exists() && !parent.delete()) throw IOException("cannot remove split parent")
        val done = File(directory, ".split.tmp")
        if (!journal.renameTo(done)) throw IOException("cannot finish batch split")
        done.deleteRecursively()
    }

    /** Drops what is too old, then the oldest until the rest fits. Returns what it dropped. */
    private fun prune(): List<String> {
        val evicted = mutableListOf<String>()
        val cutoff = System.currentTimeMillis() - maxAgeMillis
        val kept = mutableListOf<Pair<String, Long>>()
        var total = 0L

        val ids = try { pending() } catch (_: IOException) { return evicted }
        for (id in ids) {
            val file = File(directory, id)
            if (file.lastModified() < cutoff && file.delete()) {
                evicted.add(id)
                continue
            }
            kept.add(id to file.length())
            total += file.length()
        }

        var index = 0
        var count = kept.size
        while (index < kept.size && count > 1 && (total > maxBytes || count > maxBatches)) {
            val (id, bytes) = kept[index]
            if (File(directory, id).delete()) {
                evicted.add(id)
                total -= bytes
                count--
            }
            index += 1
        }
        return evicted
    }
}
