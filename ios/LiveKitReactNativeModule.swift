import livekit_react_native_webrtc
import AVFoundation
import AVFAudio
import React

struct LKEvents {
    static let kEventVolumeProcessed = "LK_VOLUME_PROCESSED";
    static let kEventMultibandProcessed = "LK_MULTIBAND_PROCESSED";
    static let kEventAudioData = "LK_AUDIO_DATA";
    static let kEventDeviceState = LKDeviceState.eventName;
}

@objc(LivekitReactNativeModule)
public class LivekitReactNativeModule: RCTEventEmitter {

    private let observerLock = NSLock()
    private var observer: (id: NSNumber, state: LKDeviceState)?
    private var invalidated = false

    /// Cache budget of 4 MiB, 512 batches and one day (livekit-telemetry/SPEC.md in rust-sdks).
    private lazy var batchStore = LKBatchStore(maxBytes: 4 * 1024 * 1024,
                                               maxBatches: 512,
                                               maxAgeSeconds: 24 * 60 * 60)

    // This cannot be initialized in init as self.bridge is given afterwards.
    private var _audioRendererManager: AudioRendererManager? = nil
    public var audioRendererManager: AudioRendererManager {
        get {
            if _audioRendererManager == nil {
                _audioRendererManager = AudioRendererManager(bridge: self.bridge)
            }

            return _audioRendererManager!
        }
    }

    @objc
    public override init() {
        super.init()
        let config = LKRTCAudioSessionConfiguration()
        config.category = AVAudioSession.Category.playAndRecord.rawValue
        // Gated on compiler version (not iOS deploy target): .allowBluetoothHFP
        // is only declared in the Xcode 26 / Swift 6.2 SDK, which replaces the
        // deprecated .allowBluetooth.
        #if swift(>=6.2)
        config.categoryOptions = [.allowAirPlay, .allowBluetoothHFP, .allowBluetoothA2DP, .defaultToSpeaker]
        #else
        config.categoryOptions = [.allowAirPlay, .allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
        #endif
        config.mode = AVAudioSession.Mode.videoChat.rawValue

        LKRTCAudioSessionConfiguration.setWebRTC(config)
    }

    @objc
    override public static func requiresMainQueueSetup() -> Bool {
        return false
    }

    @objc
    public static func setup() {
        let videoEncoderFactory = LKRTCDefaultVideoEncoderFactory()
        let simulcastVideoEncoderFactory = LKRTCVideoEncoderFactorySimulcast(primary: videoEncoderFactory, fallback: videoEncoderFactory)
        let options = LKRNWebRTCModuleOptions.sharedInstance()
        options.videoEncoderFactory = simulcastVideoEncoderFactory
        options.audioProcessingModule = LKAudioProcessingManager.sharedInstance().audioProcessingModule
    }

    @objc(configureAudio:)
    public func configureAudio(_ config: NSDictionary) {
        guard let iOSConfig = config["ios"] as? NSDictionary
        else {
            return
        }

        let defaultOutput = iOSConfig["defaultOutput"] as? String ?? "speaker"

        let rtcConfig = LKRTCAudioSessionConfiguration()
        rtcConfig.category = AVAudioSession.Category.playAndRecord.rawValue

        if (defaultOutput == "earpiece") {
            rtcConfig.categoryOptions = [.allowAirPlay, .allowBluetooth, .allowBluetoothA2DP];
            rtcConfig.mode = AVAudioSession.Mode.voiceChat.rawValue
        } else {
            rtcConfig.categoryOptions = [.allowAirPlay, .allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
            rtcConfig.mode = AVAudioSession.Mode.videoChat.rawValue
        }
        LKRTCAudioSessionConfiguration.setWebRTC(rtcConfig)
    }

    @objc(startAudioSession:withRejecter:)
    public func startAudioSession(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        let session = LKRTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        defer {
            session.unlockForConfiguration()
        }

        do {
            try session.setActive(true)
            resolve(nil)
        } catch {
            reject("startAudioSession", "Error activating audio session: \(error.localizedDescription)", error)
        }
    }

    @objc(stopAudioSession:withRejecter:)
    public func stopAudioSession(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        let session = LKRTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        defer {
            session.unlockForConfiguration()
        }

        do {
            try session.setActive(false)
            resolve(nil)
        } catch {
            reject("stopAudioSession", "Error deactivating audio session: \(error.localizedDescription)", error)
        }
    }

    @objc(showAudioRoutePicker)
    public func showAudioRoutePicker() {
        if #available(iOS 11.0, *) {
            let routePickerView = AVRoutePickerView()
            let subviews = routePickerView.subviews
            for subview in subviews {
                if subview.isKind(of: UIButton.self) {
                    let button = subview as! UIButton
                    button.sendActions(for: .touchUpInside)
                    break
                }
            }
        }
    }

    @objc(getAudioOutputsWithResolver:withRejecter:)
    public func getAudioOutputs(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock){
        resolve(["default", "force_speaker"])
    }

    @objc(selectAudioOutput:withResolver:withRejecter:)
    public func selectAudioOutput(_ deviceId: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        let session = AVAudioSession.sharedInstance()
        do {
            if (deviceId == "default") {
                try session.overrideOutputAudioPort(.none)
            } else if (deviceId == "force_speaker") {
                try session.overrideOutputAudioPort(.speaker)
            }
        } catch {
            reject("selectAudioOutput error", error.localizedDescription, error)
            return
        }

        resolve(nil)
    }

    @objc(setAppleAudioConfiguration:withResolver:withRejecter:)
    public func setAppleAudioConfiguration(_ configuration: NSDictionary, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        let session = LKRTCAudioSession.sharedInstance()
        let config = LKRTCAudioSessionConfiguration.webRTC()

        let appleAudioCategory = configuration["audioCategory"] as? String
        let appleAudioCategoryOptions = configuration["audioCategoryOptions"] as? [String]
        let appleAudioMode = configuration["audioMode"] as? String

        session.lockForConfiguration()
        defer {
            session.unlockForConfiguration()
        }

        if let appleAudioCategory = appleAudioCategory {
            config.category = AudioUtils.audioSessionCategoryFromString(appleAudioCategory).rawValue
        }

        if let appleAudioCategoryOptions = appleAudioCategoryOptions {
            config.categoryOptions = AudioUtils.audioSessionCategoryOptionsFromStrings(appleAudioCategoryOptions)
        }

        if let appleAudioMode = appleAudioMode {
            config.mode = AudioUtils.audioSessionModeFromString(appleAudioMode).rawValue
        }

        do {
            try session.setConfiguration(config)
            resolve(nil)
        } catch {
            reject("setAppleAudioConfiguration", "Error setting category: \(error.localizedDescription)", error)
            return
        }

    }

    @objc(createAudioSinkListener:trackId:)
    public func createAudioSinkListener(_ pcId: NSNumber, trackId: String) -> String {
        let renderer = AudioSinkRenderer(eventEmitter: self)
        let reactTag = self.audioRendererManager.registerRenderer(renderer)
        renderer.reactTag = reactTag
        self.audioRendererManager.attach(renderer: renderer, pcId: pcId, trackId: trackId)

        return reactTag
    }

    @objc(deleteAudioSinkListener:pcId:trackId:)
    public func deleteAudioSinkListener(_ reactTag: String, pcId: NSNumber, trackId: String) -> Any? {
        self.audioRendererManager.detach(rendererByTag: reactTag, pcId: pcId, trackId: trackId)
        self.audioRendererManager.unregisterRenderer(forReactTag: reactTag)

        return nil
    }

    @objc(createVolumeProcessor:trackId:)
    public func createVolumeProcessor(_ pcId: NSNumber, trackId: String) -> String {
        let renderer = VolumeAudioRenderer(intervalMs: 40.0, eventEmitter: self)
        let reactTag = self.audioRendererManager.registerRenderer(renderer)
        renderer.reactTag = reactTag
        self.audioRendererManager.attach(renderer: renderer, pcId: pcId, trackId: trackId)

        return reactTag
    }

    @objc(deleteVolumeProcessor:pcId:trackId:)
    public func deleteVolumeProcessor(_ reactTag: String, pcId: NSNumber, trackId: String) -> Any? {
        self.audioRendererManager.detach(rendererByTag: reactTag, pcId: pcId, trackId: trackId)
        self.audioRendererManager.unregisterRenderer(forReactTag: reactTag)

        return nil
    }

    @objc(createMultibandVolumeProcessor:pcId:trackId:)
    public func createMultibandVolumeProcessor(_ options: NSDictionary, pcId: NSNumber, trackId: String) -> String {
        let bands = (options["bands"] as? NSNumber)?.intValue ?? 5
        let minFrequency = (options["minFrequency"] as? NSNumber)?.floatValue ?? 1000
        let maxFrequency = (options["maxFrequency"] as? NSNumber)?.floatValue ?? 8000
        let intervalMs = (options["updateInterval"] as? NSNumber)?.floatValue ?? 40

        let renderer = MultibandVolumeAudioRenderer(
            bands: bands,
            minFrequency: minFrequency,
            maxFrequency: maxFrequency,
            intervalMs: intervalMs,
            eventEmitter: self
        )
        let reactTag = self.audioRendererManager.registerRenderer(renderer)
        renderer.reactTag = reactTag
        self.audioRendererManager.attach(renderer: renderer, pcId: pcId, trackId: trackId)

        return reactTag
    }

    @objc(deleteMultibandVolumeProcessor:pcId:trackId:)
    public func deleteMultibandVolumeProcessor(_ reactTag: String, pcId: NSNumber, trackId: String) -> Any? {
        self.audioRendererManager.detach(rendererByTag: reactTag, pcId: pcId, trackId: trackId)
        self.audioRendererManager.unregisterRenderer(forReactTag: reactTag)

        return nil
    }

    @objc(setDefaultAudioTrackVolume:)
    public func setDefaultAudioTrackVolume(_ volume: NSNumber) -> Any? {
        let options = LKRNWebRTCModuleOptions.sharedInstance()
        options.defaultTrackVolume = volume.doubleValue

        return nil
    }

    @objc(startDeviceStateUpdates:resolver:rejecter:)
    public func startDeviceStateUpdates(_ id: NSNumber, resolver resolve: RCTPromiseResolveBlock,
                                        rejecter reject: RCTPromiseRejectBlock) {
        observerLock.lock()
        defer { observerLock.unlock() }
        guard !invalidated else { resolve([:]); return }
        observer?.state.stop()
        let state = LKDeviceState { [weak self] change in
            self?.sendEvent(withName: LKEvents.kEventDeviceState, body: ["id": id, "state": change])
        }
        observer = (id, state)
        resolve(state.snapshot())
    }

    @objc(stopDeviceStateUpdates:)
    public func stopDeviceStateUpdates(_ id: NSNumber) {
        observerLock.lock()
        defer { observerLock.unlock() }
        guard observer?.id == id else { return }
        observer?.state.stop()
        observer = nil
    }

    /// The write-ahead cache `livekit-client`'s pipeline stores batches in. Synchronous, because
    /// its queue path has no await in it; base64 because the bridge does not carry bytes.
    ///
    /// `put` answers `nil`, never an empty list, when the batch could not be written; JavaScript
    /// turns that into a thrown error so the pipeline counts the loss. A Swift `throws` cannot
    /// cross the bridge.
    @objc(batchStorePut:body:)
    public func batchStorePut(_ id: String, body: String) -> [String]? {
        guard let data = Data(base64Encoded: body) else { return nil }
        return try? batchStore.put(id: id, body: data)
    }

    @objc(batchStoreReplace:parts:)
    public func batchStoreReplace(_ id: String, parts: [String: String]) -> NSNumber {
        let bodies = parts.compactMapValues { Data(base64Encoded: $0) }
        return NSNumber(value: bodies.count == parts.count && batchStore.replace(id: id, parts: bodies))
    }

    @objc(batchStorePending)
    public func batchStorePending() -> [String]? {
        try? batchStore.pending()
    }

    @objc(batchStoreRead:)
    public func batchStoreRead(_ id: String) -> String? {
        do {
            return try batchStore.read(id: id)?.base64EncodedString()
        } catch {
            // A one-character string cannot be base64. Null is reserved for a missing batch.
            return "!"
        }
    }

    // A blocking synchronous method must return an *object*: the TurboModule interop retains
    // whatever it gets back, so a `Bool` return is read as a pointer and segfaults the app.
    @objc(batchStoreRemove:)
    public func batchStoreRemove(_ id: String) -> NSNumber {
        NSNumber(value: (try? batchStore.remove(id: id)) != nil)
    }

    @objc(batchStoreClear)
    public func batchStoreClear() -> NSNumber {
        NSNumber(value: batchStore.clear())
    }

    override public func invalidate() {
        observerLock.lock()
        invalidated = true
        observer?.state.stop()
        observer = nil
        observerLock.unlock()
        super.invalidate()
    }

    override public func supportedEvents() -> [String]! {
        return [
            LKEvents.kEventVolumeProcessed,
            LKEvents.kEventMultibandProcessed,
            LKEvents.kEventAudioData,
            LKEvents.kEventDeviceState,
        ]
    }
}
