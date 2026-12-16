package com.livekit.reactnative

import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.os.Build
import android.os.PowerManager
import androidx.annotation.RequiresApi

/**
 * Thermal state, power save mode and memory pressure: signals used by the telemetry sampling policy
 * and no browser can answer. The pipeline never measures any of them itself — measuring CPU costs
 * CPU — so each value here is the OS's own judgement, reported when it changes.
 *
 * Both platforms use the same normalized state names, so their records describe
 * the same thing.
 *
 * https://github.com/livekit/rust-sdks/blob/main/livekit-telemetry/SPEC.md
 */
internal class DeviceStateMonitor(
    private val context: Context,
    private val onChange: (Map<String, Any>) -> Unit,
) {
    companion object {
        const val EVENT_NAME = "LK_DEVICE_STATE"

        /** `PowerManager.THERMAL_STATUS_*` collapsed onto the shared four levels. */
        fun thermalName(status: Int): String = when (status) {
            PowerManager.THERMAL_STATUS_NONE -> "nominal"
            PowerManager.THERMAL_STATUS_LIGHT -> "fair"
            PowerManager.THERMAL_STATUS_MODERATE, PowerManager.THERMAL_STATUS_SEVERE -> "serious"
            else -> "critical"
        }

        /**
         * `onTrimMemory` levels as the Android SDK maps them: COMPLETE and RUNNING_CRITICAL are
         * critical, every other trim is a warning. UI_HIDDEN is not a memory signal (it fires on
         * every backgrounding) and maps to null. The OS never says pressure is over; JavaScript
         * counts it as normal again when the app returns to the foreground.
         */
        fun memoryName(level: Int): String? = when (level) {
            ComponentCallbacks2.TRIM_MEMORY_COMPLETE,
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
            -> "critical"
            ComponentCallbacks2.TRIM_MEMORY_MODERATE,
            ComponentCallbacks2.TRIM_MEMORY_BACKGROUND,
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW,
            ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE,
            -> "warning"
            else -> null
        }
    }

    private val powerManager = context.getSystemService(Context.POWER_SERVICE) as PowerManager

    // Lazy, and touched only behind the SDK_INT >= Q checks below: an eager initializer would
    // load a class implementing an API 29 interface in the constructor, which fails to link on
    // API 24-28 and takes the whole native module down with it.
    @get:RequiresApi(Build.VERSION_CODES.Q)
    private val thermalListener by lazy {
        PowerManager.OnThermalStatusChangedListener { status ->
            onChange(mapOf("thermal" to thermalName(status)))
        }
    }

    private val powerSaveReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            onChange(mapOf("lowPower" to powerManager.isPowerSaveMode))
        }
    }

    private val memoryCallbacks = object : ComponentCallbacks2 {
        override fun onTrimMemory(level: Int) {
            memoryName(level)?.let { onChange(mapOf("memory" to it)) }
        }
        override fun onConfigurationChanged(newConfig: Configuration) = Unit

        @Deprecated("Required by ComponentCallbacks2 below API 34")
        override fun onLowMemory() = onChange(mapOf("memory" to "critical"))
    }

    private var started = false

    fun start() {
        if (started) return
        started = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            powerManager.addThermalStatusListener(thermalListener)
        }
        context.registerReceiver(
            powerSaveReceiver,
            IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED),
        )
        context.applicationContext.registerComponentCallbacks(memoryCallbacks)
    }

    fun stop() {
        if (!started) return
        started = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            powerManager.removeThermalStatusListener(thermalListener)
        }
        runCatching { context.unregisterReceiver(powerSaveReceiver) }
        context.applicationContext.unregisterComponentCallbacks(memoryCallbacks)
    }

    /** Everything that is a state rather than an edge, for the first report. */
    fun snapshot(): Map<String, Any> = buildMap {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            put("thermal", thermalName(powerManager.currentThermalStatus))
        }
        put("lowPower", powerManager.isPowerSaveMode)
    }
}
