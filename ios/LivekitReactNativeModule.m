#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import "LKRNWebRTCModule.h"

@interface RCT_EXTERN_MODULE(LivekitReactNativeModule, RCTEventEmitter)

RCT_EXTERN_METHOD(configureAudio:(NSDictionary *) config)
RCT_EXTERN_METHOD(startAudioSession:(RCTPromiseResolveBlock)resolve
                  withRejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(stopAudioSession:(RCTPromiseResolveBlock)resolve
                  withRejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(setDefaultAudioTrackVolume:(nonnull NSNumber *) volume)

RCT_EXTERN_METHOD(startDeviceStateUpdates:(nonnull NSNumber *)observerId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(stopDeviceStateUpdates:(nonnull NSNumber *)observerId)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(batchStorePut:(nonnull NSString *)id
                                        body:(nonnull NSString *)body)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(batchStoreReplace:(nonnull NSString *)id
                                        parts:(nonnull NSDictionary *)parts)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(batchStorePending)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(batchStoreRead:(nonnull NSString *)id)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(batchStoreRemove:(nonnull NSString *)id)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(batchStoreClear)

RCT_EXTERN_METHOD(showAudioRoutePicker)
RCT_EXTERN_METHOD(getAudioOutputsWithResolver:(RCTPromiseResolveBlock)resolve
                  withRejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(selectAudioOutput:(NSString *)deviceId
                  withResolver:(RCTPromiseResolveBlock)resolve
                  withRejecter:(RCTPromiseRejectBlock)reject)


/// Configure audio config for WebRTC
RCT_EXTERN_METHOD(setAppleAudioConfiguration:(NSDictionary *)configuration
                  withResolver:(RCTPromiseResolveBlock)resolve
                  withRejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(createAudioSinkListener:(nonnull NSNumber *)pcId
                                        trackId:(nonnull NSString *)trackId)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(deleteAudioSinkListener:(nonnull NSString *)reactTag
                                        pcId:(nonnull NSNumber *)pcId
                                        trackId:(nonnull NSString *)trackId)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(createVolumeProcessor:(nonnull NSNumber *)pcId
                                        trackId:(nonnull NSString *)trackId)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(deleteVolumeProcessor:(nonnull NSString *)reactTag
                                        pcId:(nonnull NSNumber *)pcId
                                        trackId:(nonnull NSString *)trackId)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(createMultibandVolumeProcessor:(NSDictionary *)options
                                        pcId:(nonnull NSNumber *)pcId
                                        trackId:(nonnull NSString *)trackId)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(deleteMultibandVolumeProcessor:(nonnull NSString *)reactTag
                                        pcId:(nonnull NSNumber *)pcId
                                        trackId:(nonnull NSString *)trackId)

+(BOOL)requiresMainQueueSetup {
  return NO;
}

@end
