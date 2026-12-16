package com.livekit.reactnative

import android.media.AudioAttributes
import android.util.Base64
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.livekit.reactnative.audio.AudioDeviceKind
import com.livekit.reactnative.audio.AudioManagerUtils
import com.livekit.reactnative.audio.AudioSwitchManager
import com.livekit.reactnative.audio.events.Events
import com.livekit.reactnative.audio.processing.AudioSinkManager
import com.livekit.reactnative.audio.processing.AudioSinkProcessor
import com.livekit.reactnative.audio.processing.MultibandVolumeProcessor
import com.livekit.reactnative.audio.processing.VolumeProcessor
import io.livekit.reactnative.webrtc.WebRTCModuleOptions
import livekit.org.webrtc.audio.WebRtcAudioTrackHelper
import java.io.File
import java.lang.Thread.sleep
import kotlin.concurrent.thread
import kotlin.time.Duration.Companion.milliseconds

// NOTE: As of 0.80 react-native new architecture requires all
// @ReactMethod(isBlockingSynchronousMethod = true)
// annotated methods to be non-void.

class LivekitReactNativeModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    val audioSinkManager = AudioSinkManager(reactContext)
    val audioManager = AudioSwitchManager(reactContext.applicationContext)

    private var observer: Pair<Double, DeviceStateMonitor>? = null
    private var invalidated = false

    /**
     * The write-ahead cache `livekit-client`'s pipeline stores batches in. Synchronous, because its
     * queue path has no await in it; base64 because the bridge does not carry bytes.
     *
     * Cache budget of 4 MiB, 512 batches and one day (livekit-telemetry/SPEC.md in rust-sdks).
     */
    private val batchStore by lazy {
        BatchStore(
            File(reactContext.cacheDir, "livekit-telemetry"),
            File(reactContext.noBackupFilesDir, "livekit-telemetry-purge"),
            4L * 1024 * 1024, 512, 24L * 60 * 60 * 1000,
        )
    }

    /**
     * Answers null, never an empty list, when the batch could not be written; JavaScript turns that
     * into a thrown error so the pipeline counts the loss.
     */
    @ReactMethod(isBlockingSynchronousMethod = true)
    fun batchStorePut(id: String, body: String): WritableArray? {
        val evicted = try {
            batchStore.put(id, Base64.decode(body, Base64.NO_WRAP))
        } catch (error: Exception) {
            return null
        }
        val out = Arguments.createArray()
        evicted.forEach { out.pushString(it) }
        return out
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun batchStoreReplace(id: String, parts: ReadableMap): Boolean {
        return try {
            val bodies = parts.toHashMap().mapValues { (_, body) ->
                Base64.decode(body as? String ?: return false, Base64.NO_WRAP)
            }
            batchStore.replace(id, bodies)
        } catch (_: Exception) {
            false
        }
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun batchStorePending(): WritableArray? = try {
        Arguments.createArray().also { out -> batchStore.pending().forEach { out.pushString(it) } }
    } catch (_: Exception) {
        null
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun batchStoreRead(id: String): String? = try {
        batchStore.read(id)?.let { Base64.encodeToString(it, Base64.NO_WRAP) }
    } catch (_: Exception) {
        // A one-character string cannot be base64. Null is reserved for a missing batch.
        "!"
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun batchStoreRemove(id: String): Boolean = try {
        batchStore.remove(id)
        true
    } catch (_: Exception) {
        false
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun batchStoreClear(): Boolean = try {
        batchStore.clear()
    } catch (_: SecurityException) {
        false
    }

    /**
     * The first state comes back on the promise rather than as an event — an event sent from inside
     * this call would race the listener JS is registering around it, and be dropped.
     */
    @Synchronized
    @ReactMethod
    fun startDeviceStateUpdates(id: Double, promise: Promise) {
        if (invalidated) {
            promise.resolve(Arguments.createMap())
            return
        }
        observer?.second?.stop()
        val context = reactApplicationContext
        val monitor = DeviceStateMonitor(context.applicationContext) { change ->
            if (!context.hasActiveReactInstance()) return@DeviceStateMonitor
            val event = Arguments.createMap().apply {
                putDouble("id", id)
                putMap("state", Arguments.makeNativeMap(change))
            }
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(DeviceStateMonitor.EVENT_NAME, event)
        }
        observer = id to monitor
        try {
            monitor.start()
            promise.resolve(Arguments.makeNativeMap(monitor.snapshot()))
        } catch (error: RuntimeException) {
            stopDeviceStateUpdates(id)
            promise.reject("device_state", error)
        }
    }

    @Synchronized
    @ReactMethod
    fun stopDeviceStateUpdates(id: Double) {
        if (observer?.first != id) return
        observer?.second?.stop()
        observer = null
    }

    override fun getName(): String {
        return "LivekitReactNativeModule"
    }

    @ReactMethod
    fun configureAudio(config: ReadableMap) {
        val androidConfig = config.getMap("android") ?: return

        if (androidConfig.hasKey("preferredOutputList")) {
            androidConfig.getArray("preferredOutputList")?.let { preferredOutputList ->
                val preferredDeviceList = preferredOutputList.toArrayList().mapNotNull { output ->
                    val outputStr = output as? String
                    AudioDeviceKind.fromTypeName(outputStr)?.audioDeviceClass
                }
                audioManager.preferredDeviceList = preferredDeviceList
            }
        }

        if (androidConfig.hasKey("audioTypeOptions")) {
            val audioTypeOptions = androidConfig.getMap("audioTypeOptions") ?: return

            val adm = LiveKitReactNative.audioDeviceModule
            val oldAudioAttributes = WebRtcAudioTrackHelper.getAudioOutputAttributes(adm)
            val attributesBuilder = AudioAttributes.Builder(oldAudioAttributes)

            if (audioTypeOptions.hasKey("manageAudioFocus")) {
                val manageFocus = audioTypeOptions.getBoolean("manageAudioFocus")
                audioManager.setManageAudioFocus(manageFocus)
            }
            if (audioTypeOptions.hasKey("audioMode")) {
                audioTypeOptions.getString("audioMode")?.let { audioModeString ->
                    val audioMode = AudioManagerUtils.audioModeFromString(audioModeString)
                    if (audioMode != null) {
                        audioManager.setAudioMode(audioMode)
                    }
                }
            }

            if (audioTypeOptions.hasKey("audioFocusMode")) {
                audioTypeOptions.getString("audioFocusMode")?.let { focusModeString ->
                    val focusMode = AudioManagerUtils.focusModeFromString(focusModeString)
                    if (focusMode != null) {
                        audioManager.setFocusMode(focusMode)
                    }
                }
            }

            if (audioTypeOptions.hasKey("audioStreamType")) {
                audioTypeOptions.getString("audioStreamType")?.let { streamTypeString ->
                    val streamType = AudioManagerUtils.audioStreamTypeFromString(streamTypeString)
                    if (streamType != null) {
                        audioManager.setAudioStreamType(streamType)
                    }
                }
            }

            if (audioTypeOptions.hasKey("audioAttributesUsageType")) {
                audioTypeOptions.getString("audioAttributesUsageType")?.let { usageTypeString ->
                    val usageType = AudioManagerUtils.audioAttributesUsageTypeFromString(usageTypeString)
                    if (usageType != null) {
                        audioManager.setAudioAttributesUsageType(usageType)
                        attributesBuilder.setUsage(usageType)
                    }
                }
            }

            if (audioTypeOptions.hasKey("audioAttributesContentType")) {
                audioTypeOptions.getString("audioAttributesContentType")?.let { contentTypeString ->
                    val contentType = AudioManagerUtils.audioAttributesContentTypeFromString(contentTypeString)
                    if (contentType != null) {
                        audioManager.setAudioAttributesContentType(contentType)
                        attributesBuilder.setContentType(contentType)
                    }
                }
            }

            if (audioTypeOptions.hasKey("forceHandleAudioRouting")) {
                val force = audioTypeOptions.getBoolean("forceHandleAudioRouting")
                audioManager.setForceHandleAudioRouting(force)
            }

            WebRtcAudioTrackHelper.setAudioOutputAttributes(adm, attributesBuilder.build())
        }
    }

    @ReactMethod
    fun startAudioSession() {
        audioManager.start()
    }

    @ReactMethod
    fun stopAudioSession() {
        audioManager.stop()
    }

    @ReactMethod
    fun getAudioOutputs(promise: Promise) {
        val deviceIds = audioManager.availableAudioDevices()
            .mapNotNull { device -> AudioDeviceKind.fromAudioDevice(device)?.typeName }
        promise.resolve(Arguments.makeNativeArray(deviceIds))
    }

    @ReactMethod
    fun selectAudioOutput(deviceId: String, promise: Promise) {
        audioManager.selectAudioOutput(AudioDeviceKind.fromTypeName(deviceId))
        promise.resolve(null)
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun createAudioSinkListener(pcId: Int, trackId: String): String {
        val processor = AudioSinkProcessor(reactApplicationContext)
        val reactTag = audioSinkManager.registerSink(processor)
        audioSinkManager.attachSinkToTrack(processor, pcId, trackId)
        processor.reactTag = reactTag

        return reactTag
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun deleteAudioSinkListener(reactTag: String, pcId: Int, trackId: String): Boolean {
        audioSinkManager.detachSinkFromTrack(reactTag, pcId, trackId)
        audioSinkManager.unregisterSink(reactTag)
        return true
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun createVolumeProcessor(pcId: Int, trackId: String): String {
        val processor = VolumeProcessor(reactApplicationContext)
        val reactTag = audioSinkManager.registerSink(processor)
        audioSinkManager.attachSinkToTrack(processor, pcId, trackId)
        processor.reactTag = reactTag

        return reactTag
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun deleteVolumeProcessor(reactTag: String, pcId: Int, trackId: String): Boolean {
        audioSinkManager.detachSinkFromTrack(reactTag, pcId, trackId)
        audioSinkManager.unregisterSink(reactTag)
        return true
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun createMultibandVolumeProcessor(options: ReadableMap, pcId: Int, trackId: String): String {
        val bands = options.getInt("bands")
        val minFrequency = options.getDouble("minFrequency")
        val maxFrequency = options.getDouble("maxFrequency")
        val intervalMs = options.getDouble("updateInterval")

        val processor = MultibandVolumeProcessor(
            minFrequency = minFrequency.toFloat(),
            maxFrequency = maxFrequency.toFloat(),
            barCount = bands,
            interval = intervalMs.milliseconds,
            reactContext = reactApplicationContext
        )
        val reactTag = audioSinkManager.registerSink(processor)
        processor.reactTag = reactTag
        audioSinkManager.attachSinkToTrack(processor, pcId, trackId)

        processor.start()

        return reactTag
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun deleteMultibandVolumeProcessor(reactTag: String, pcId: Int, trackId: String): Boolean {
        val volumeProcessor =
            audioSinkManager.getSink(reactTag) ?: throw IllegalArgumentException("Can't find volume processor for $reactTag")
        audioSinkManager.detachSinkFromTrack(volumeProcessor, pcId, trackId)
        audioSinkManager.unregisterSink(volumeProcessor)
        val multibandVolumeProcessor = volumeProcessor as? MultibandVolumeProcessor

        if (multibandVolumeProcessor != null) {
            multibandVolumeProcessor.release()
        } else {
            Log.w(name, "deleteMultibandVolumeProcessor called, but non-MultibandVolumeProcessor found?!")
            return false
        }

        return true
    }

    @ReactMethod
    fun addListener(eventName: String?) {
        // Keep: Required for RN built in Event Emitter Calls.
    }

    @ReactMethod
    fun removeListeners(count: Int?) {
        // Keep: Required for RN built in Event Emitter Calls.
    }

    @ReactMethod
    fun setDefaultAudioTrackVolume(volume: Double) {
        WebRTCModuleOptions.getInstance().defaultTrackVolume = volume
    }

    @Synchronized
    override fun invalidate() {
        invalidated = true
        observer?.second?.stop()
        observer = null
        LiveKitReactNative.invalidate(reactApplicationContext)
    }
}
