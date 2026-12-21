import type { LocalVideoTrack } from 'livekit-client';
import { log } from '../logger';

/**
 * How much FlexFEC a level asks for, as repair packets relative to media packets.
 */
export type FecProtectionLevel = 'low' | 'medium' | 'high';

/**
 * Proactive FlexFEC protection for a published video track, see
 * {@link setPublishFecProtection}.
 *
 * - `disabled`: no repair packets.
 * - `adaptive`: protection follows the reported packet loss. This is what
 *   WebRTC does when no protection is set.
 * - `fixed`: always protects at `level`.
 * - `minimum`: adaptive, but never below `level`.
 */
export type FecProtection =
  | { mode: 'disabled' | 'adaptive' }
  | { mode: 'fixed' | 'minimum'; level: FecProtectionLevel };

/**
 * The FEC protection policy `@livekit/react-native-webrtc` reads from and
 * writes to `RTCRtpSendParameters.fecProtection`.
 */
type NativeFecProtection = {
  mode: FecProtection['mode'];
  protectionFactor: number;
};

type FecSendParameters = {
  fecProtection?: NativeFecProtection | null;
};

/**
 * The part of a `@livekit/react-native-webrtc` sender used here. livekit-client
 * types its senders with the DOM's `RTCRtpSender`, which has no FEC field.
 */
interface RtpSender {
  getParameters(): FecSendParameters;
  setParameters(parameters: FecSendParameters): Promise<void>;
}

// The same factors the server uses for subscribers and the other SDKs use
// for publishers.
const protectionFactors: Record<FecProtectionLevel, number> = {
  low: 0.15,
  medium: 0.25,
  high: 0.35,
};

const requestedProtection = new WeakMap<LocalVideoTrack, FecProtection>();
// Keyed by sender, not by track: a track without a sender (after unpublishing)
// or with a replacement sender that never accepted the request reports
// adaptive, not the protection of the sender it no longer has.
const appliedProtection = new WeakMap<RtpSender, FecProtection>();
const hookedTracks = new WeakSet<LocalVideoTrack>();
let warnedUnsupported = false;

/**
 * The FlexFEC protection the track's current sender applies: the last protection
 * set with {@link setPublishFecProtection} that the sender accepted, or
 * `adaptive`, WebRTC's default, when none was. A track without a sender reports
 * `adaptive`. A request that the sender rejected, that the native module
 * dropped (an older `@livekit/react-native-webrtc`), or that was made before the
 * track had a sender, is not reported until it is applied. The request itself
 * is kept and applied to later senders.
 */
export function getPublishFecProtection(track: LocalVideoTrack): FecProtection {
  const sender: RtpSender | undefined = track.sender;
  const protection = sender ? appliedProtection.get(sender) : undefined;
  return protection ? { ...protection } : { mode: 'adaptive' };
}

/**
 * Sets the proactive FlexFEC protection that this client sends with a
 * published video track.
 *
 * The protection is applied to every sender of the track, including the
 * sender of a backup codec, and again whenever the track gets a new sender,
 * such as when it is republished after a reconnect. Until this is called the
 * track keeps WebRTC's default, which adapts the protection to the reported
 * packet loss.
 *
 * Repair packets are only sent when FlexFEC was negotiated, which requires
 * FlexFEC enabled in the native `setup` call (the default), the room-level
 * switch `RoomOptions.flexFec` of livekit-client on (the default) and a server
 * with upstream FlexFEC enabled. In a room with the switch off nothing is
 * negotiated, so the protection set here has no effect. WebRTC does not
 * protect simulcast tracks with FlexFEC, so this only takes effect for a track
 * published with `simulcast: false`, or with an SVC codec. Repair packets are
 * sent out of the track's own bitrate, so more protection leaves less bitrate
 * for the video itself.
 *
 * The request is remembered and applied to senders created later, even when
 * it could not be applied to the current one. Read what is applied with
 * {@link getPublishFecProtection}.
 *
 * ```ts
 * const publication = await room.localParticipant.publishTrack(track, {
 *   simulcast: false,
 * });
 * await setPublishFecProtection(track, { mode: 'minimum', level: 'medium' });
 * ```
 */
export async function setPublishFecProtection(
  track: LocalVideoTrack,
  protection: FecProtection
): Promise<void> {
  if (track.kind !== 'video') {
    throw new TypeError('FEC protection can only be set on a video track');
  }
  requestedProtection.set(track, { ...protection });
  hookNewSenders(track);

  // One sender at a time, like livekit-client does for its own parameter
  // updates. The track's own sender decides what is reported as applied.
  const sender: RtpSender | undefined = track.sender;
  if (sender) {
    await applyProtection(track, sender, true);
  }
  for (const info of track.simulcastCodecs.values()) {
    const backup: RtpSender | undefined = info.sender;
    if (backup) {
      await applyProtection(track, backup, false);
    }
  }
}

function toNative(protection: FecProtection): NativeFecProtection {
  switch (protection.mode) {
    case 'disabled':
    case 'adaptive':
      return { mode: protection.mode, protectionFactor: 0 };
    case 'fixed':
    case 'minimum':
      return {
        mode: protection.mode,
        protectionFactor: protectionFactors[protection.level],
      };
  }
}

async function applyProtection(
  track: LocalVideoTrack,
  sender: RtpSender,
  primary: boolean
): Promise<void> {
  const protection = requestedProtection.get(track);
  if (!protection) {
    return;
  }
  // Changed in place on purpose: the react-native-webrtc sender returns its
  // cached parameters, so a parameter update livekit-client starts before this
  // one completes reads the protection from the same object and keeps it.
  const params = sender.getParameters();
  const previous = params.fecProtection;
  params.fecProtection = toNative(protection);
  try {
    await sender.setParameters(params);
  } catch (error) {
    params.fecProtection = previous;
    log.warn('failed to set FEC protection', error);
    return;
  }

  if (!sender.getParameters().fecProtection) {
    appliedProtection.delete(sender);
    if (!warnedUnsupported) {
      warnedUnsupported = true;
      log.warn(
        'FEC protection is not supported by this version of @livekit/react-native-webrtc'
      );
    }
    return;
  }
  if (primary) {
    appliedProtection.set(sender, { ...protection });
  }
}

/**
 * Applies the requested protection to senders that livekit-client creates for
 * the track later: a new primary sender when the track is republished, and
 * the sender of a backup codec once a subscriber asks for it.
 */
function hookNewSenders(track: LocalVideoTrack) {
  if (hookedTracks.has(track)) {
    return;
  }
  const descriptor = findPropertyDescriptor(track, 'sender');
  const getSender = descriptor?.get;
  const setSender = descriptor?.set;
  if (!getSender || !setSender) {
    log.warn('cannot follow new senders of the track for FEC protection');
    return;
  }
  hookedTracks.add(track);

  Object.defineProperty(track, 'sender', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get(this: LocalVideoTrack) {
      return getSender.call(this);
    },
    set(this: LocalVideoTrack, sender: RtpSender | undefined) {
      setSender.call(this, sender);
      if (sender) {
        applyProtection(this, sender, true);
      }
    },
  });

  const setSimulcastTrackSender = track.setSimulcastTrackSender;
  track.setSimulcastTrackSender = async function (
    this: LocalVideoTrack,
    ...args: Parameters<LocalVideoTrack['setSimulcastTrackSender']>
  ) {
    await setSimulcastTrackSender.apply(this, args);
    const sender: RtpSender = args[1];
    await applyProtection(this, sender, false);
  };
}

function findPropertyDescriptor(
  target: object,
  key: PropertyKey
): PropertyDescriptor | undefined {
  for (
    let proto: object | null = target;
    proto;
    proto = Object.getPrototypeOf(proto)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);
    if (descriptor) {
      return descriptor;
    }
  }
  return undefined;
}
