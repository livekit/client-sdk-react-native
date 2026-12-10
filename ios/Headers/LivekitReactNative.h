//
//  LivekitReactNative.h
//  LivekitReactNative
//
//  Copyright © 2022-2025 LiveKit. All rights reserved.
//

@interface LivekitReactNative : NSObject
+(void)setup;

/// Same as `setup`, and enables sending FlexFEC forward error correction for
/// published video when `enableFlexFec` is YES.
///
/// When enabled, video tracks published without simulcast offer `flexfec-03`
/// and can send repair packets to the server, at a rate WebRTC adapts to the
/// reported packet loss unless `setPublishFecProtection` sets one. Receiving
/// needs no switch: WebRTC always accepts `flexfec-03` on subscribed video
/// tracks.
+(void)setupWithFlexFecEnabled:(BOOL)enableFlexFec NS_SWIFT_NAME(setup(enableFlexFec:));
@end
