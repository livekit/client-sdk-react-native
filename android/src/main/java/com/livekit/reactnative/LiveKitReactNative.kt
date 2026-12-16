package com.livekit.reactnative

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.os.Build
import com.livekit.reactnative.audio.AudioType
import com.livekit.reactnative.audio.processing.AudioProcessingController
import com.livekit.reactnative.audio.processing.AudioRecordSamplesDispatcher
import com.livekit.reactnative.audio.processing.CustomAudioProcessingController
import com.livekit.reactnative.video.CustomVideoDecoderFactory
import com.livekit.reactnative.video.CustomVideoEncoderFactory
import io.livekit.reactnative.webrtc.WebRTCModuleOptions
import livekit.org.webrtc.audio.JavaAudioDeviceModule
import java.util.concurrent.Callable

object LiveKitReactNative {

    // WARP: fold the DTLS handshake into the ICE handshake. Field trials are read
    // when the PeerConnectionFactory is created, so this can only be set here, not
    // from JS. The format is "Key/Value/" repeated, so this concatenates onto
    // whatever the app already set.
    private const val WARP_FIELD_TRIALS = "WebRTC-IceHandshakeDtls/Enabled/"

    // FlexFEC: offer flexfec-03 and send repair packets for published video.
    private const val FLEXFEC_FIELD_TRIALS =
        "WebRTC-FlexFEC-03-Advertised/Enabled/WebRTC-FlexFEC-03/Enabled/"


    private var audioType: AudioType = AudioType.CommunicationAudioType()

    @SuppressLint("StaticFieldLeak")
    private var adm: JavaAudioDeviceModule? = null

    val audioDeviceModule: JavaAudioDeviceModule
        get() {
            return this.adm
                ?: throw IllegalStateException("Audio device module is not initialized! Did you remember to call LiveKitReactNative.setup in your Application.onCreate?")
        }

    private var _audioProcessingController: CustomAudioProcessingController? = null

    val audioProcessingController: AudioProcessingController
        get() {
            return this._audioProcessingController
                ?: throw IllegalStateException("audioProcessingController is not initialized! Did you remember to call LiveKitReactNative.setup in your Application.onCreate?")
        }


    private var _audioRecordSamplesDispatcher: AudioRecordSamplesDispatcher? = null

    val audioRecordSamplesDispatcher: AudioRecordSamplesDispatcher
        get() {
            return this._audioRecordSamplesDispatcher ?:
                throw IllegalStateException("audioRecordSamplesDispatcher is not initialized! Did you remember to call LiveKitReactNative.setup in your Application.onCreate?")
        }


    /**
     * Initializes components required for LiveKit to work on Android.
     *
     * Must be called from your [Application.onCreate] method before any other react-native
     * initialization.
     *
     * @param enableFlexFec Enables sending FlexFEC forward error correction for published video,
     * for the whole process. When enabled, video tracks published without simulcast offer
     * `flexfec-03` and can send repair packets to the server, at a rate WebRTC adapts to the
     * reported packet loss unless `setPublishFecProtection` sets one. Enabled by default. Turn
     * FlexFEC off for a single room with `RoomOptions.flexFec` instead; pass `false` here only
     * to keep it out of every peer connection. Receiving needs no switch: WebRTC always accepts
     * `flexfec-03` on subscribed video tracks.
     */
    @JvmStatic
    @JvmOverloads
    fun setup(
        context: Context,
        audioType: AudioType = AudioType.CommunicationAudioType(),
        enableFlexFec: Boolean = true,
    ) {
        _audioRecordSamplesDispatcher = AudioRecordSamplesDispatcher()

        this.audioType = audioType
        val options = WebRTCModuleOptions.getInstance()
        options.fieldTrials = (options.fieldTrials ?: "") + WARP_FIELD_TRIALS +
            (if (enableFlexFec) FLEXFEC_FIELD_TRIALS else "")
        options.videoEncoderFactory = CustomVideoEncoderFactory(null, true, true)
        options.videoDecoderFactory = CustomVideoDecoderFactory()
        options.enableMediaProjectionService = true

        setupAdm(context)
        options.audioDeviceModule = adm
        // CustomAudioProcessingController can't be instantiated before WebRTC is loaded.
        options.audioProcessingFactoryFactory = Callable {
            val apc = CustomAudioProcessingController()
            _audioProcessingController = apc
            return@Callable apc.externalAudioProcessor
        }

    }

    private fun setupAdm(context: Context) {
        val useHardwareAudioProcessing = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

        adm = JavaAudioDeviceModule.builder(context)
            .setUseHardwareAcousticEchoCanceler(useHardwareAudioProcessing)
            .setUseHardwareNoiseSuppressor(useHardwareAudioProcessing)
            .setAudioAttributes(audioType.audioAttributes)
            .setSamplesReadyCallback(audioRecordSamplesDispatcher)
            .createAudioDeviceModule()
    }

    internal fun invalidate(context: Context) {
        val options = WebRTCModuleOptions.getInstance()
        if (options.audioDeviceModule == adm) {
            options.audioDeviceModule = null
        }
        adm?.release()
        adm = null

        _audioProcessingController = null

        // adm needs to be re-setup with a new one each time.
        setupAdm(context)
        options.audioDeviceModule = adm

    }
}