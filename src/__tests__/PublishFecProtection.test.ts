import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { LocalVideoTrack } from 'livekit-client';
import {
  getPublishFecProtection,
  setPublishFecProtection,
} from '../fec/PublishFecProtection';
import { log } from '../logger';

type Params = Record<string, unknown> & {
  fecProtection?: { mode: string; protectionFactor: number } | null;
};

/**
 * Behaves like a `@livekit/react-native-webrtc` sender: `getParameters`
 * returns the cached parameters themselves, `setParameters` snapshots its
 * argument when called and replaces the cache once the native call returns.
 */
class FakeSender {
  cache: Params = { encodings: [{}], fecProtection: null };
  sent: Params[] = [];
  fail = false;
  supportsFec = true;

  getParameters(): Params {
    return this.cache;
  }

  async setParameters(params: Params): Promise<void> {
    const snapshot: Params = JSON.parse(JSON.stringify(params));
    this.sent.push(snapshot);
    await Promise.resolve();
    if (this.fail) {
      throw new Error('setParameters failed');
    }
    if (!this.supportsFec) {
      delete snapshot.fecProtection;
    }
    this.cache = snapshot;
  }
}

/** The parts of livekit-client's LocalVideoTrack that the helper touches. */
class FakeTrackBase {
  private _sender?: FakeSender;
  degradationPreference?: string;

  get sender(): FakeSender | undefined {
    return this._sender;
  }

  set sender(sender: FakeSender | undefined) {
    this._sender = sender;
    // livekit-client starts this without awaiting it.
    if (sender && this.degradationPreference) {
      const params = sender.getParameters();
      params.degradationPreference = this.degradationPreference;
      sender.setParameters(params);
    }
  }
}

class FakeTrack extends FakeTrackBase {
  kind = 'video';
  simulcastCodecs = new Map<string, { sender?: FakeSender }>();

  async setSimulcastTrackSender(codec: string, sender: FakeSender) {
    const info = this.simulcastCodecs.get(codec);
    if (info) {
      info.sender = sender;
    }
  }
}

const asTrack = (track: FakeTrack) => track as unknown as LocalVideoTrack;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('setPublishFecProtection', () => {
  let track: FakeTrack;
  let sender: FakeSender;

  beforeEach(() => {
    track = new FakeTrack();
    sender = new FakeSender();
    track.sender = sender;
  });

  it('maps each level to its protection factor', async () => {
    for (const [level, factor] of [
      ['low', 0.15],
      ['medium', 0.25],
      ['high', 0.35],
    ] as const) {
      await setPublishFecProtection(asTrack(track), { mode: 'fixed', level });
      expect(sender.cache.fecProtection).toEqual({
        mode: 'fixed',
        protectionFactor: factor,
      });
    }
  });

  it('sends a zero factor for modes without a level', async () => {
    await setPublishFecProtection(asTrack(track), { mode: 'adaptive' });
    expect(sender.cache.fecProtection).toEqual({
      mode: 'adaptive',
      protectionFactor: 0,
    });

    await setPublishFecProtection(asTrack(track), { mode: 'disabled' });
    expect(sender.cache.fecProtection).toEqual({
      mode: 'disabled',
      protectionFactor: 0,
    });
  });

  it('applies to an existing backup codec sender', async () => {
    const backup = new FakeSender();
    track.simulcastCodecs.set('vp8', { sender: backup });

    await setPublishFecProtection(asTrack(track), {
      mode: 'minimum',
      level: 'high',
    });

    expect(sender.cache.fecProtection?.mode).toBe('minimum');
    expect(backup.cache.fecProtection).toEqual({
      mode: 'minimum',
      protectionFactor: 0.35,
    });
  });

  it('applies to a backup codec sender added later', async () => {
    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'low',
    });

    const backup = new FakeSender();
    track.simulcastCodecs.set('vp8', {});
    await track.setSimulcastTrackSender('vp8', backup);

    expect(backup.cache.fecProtection).toEqual({
      mode: 'fixed',
      protectionFactor: 0.15,
    });
  });

  it('applies to a new sender when the track is republished', async () => {
    track.degradationPreference = 'maintain-resolution';
    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'medium',
    });

    const republished = new FakeSender();
    track.sender = republished;
    await flush();

    expect(track.sender).toBe(republished);
    // livekit-client's own update went first, the protection after it.
    expect(republished.sent).toHaveLength(2);
    expect(republished.cache.degradationPreference).toBe('maintain-resolution');
    expect(republished.cache.fecProtection).toEqual({
      mode: 'fixed',
      protectionFactor: 0.25,
    });
  });

  it('is kept by a parameter update started while it is applied', async () => {
    const pending = setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'high',
    });

    // Like a livekit-client encodings update, from the cached parameters.
    const params = sender.getParameters();
    params.encodings = [{ active: false }];
    const update = sender.setParameters(params);
    await Promise.all([pending, update]);

    expect(sender.cache.encodings).toEqual([{ active: false }]);
    expect(sender.cache.fecProtection).toEqual({
      mode: 'fixed',
      protectionFactor: 0.35,
    });
  });

  it('restores the cached parameters when setting fails', async () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    sender.fail = true;

    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'high',
    });

    expect(sender.cache.fecProtection).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('warns when the native module drops the protection', async () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    sender.supportsFec = false;

    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'high',
    });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not supported'));
    warn.mockRestore();
  });

  it('rejects an audio track', async () => {
    const audio = new FakeTrack();
    audio.kind = 'audio';

    await expect(
      setPublishFecProtection(asTrack(audio), { mode: 'adaptive' })
    ).rejects.toThrow(TypeError);
  });
});

describe('getPublishFecProtection', () => {
  it('is adaptive until a protection is set', () => {
    expect(getPublishFecProtection(asTrack(new FakeTrack()))).toEqual({
      mode: 'adaptive',
    });
  });

  it('returns the protection last set, switched at any time', async () => {
    const track = new FakeTrack();
    track.sender = new FakeSender();
    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'high',
    });
    await setPublishFecProtection(asTrack(track), { mode: 'disabled' });
    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'disabled',
    });
  });

  it('keeps reporting the applied protection when setting fails', async () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    const track = new FakeTrack();
    const sender = new FakeSender();
    track.sender = sender;
    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'low',
    });

    sender.fail = true;
    await setPublishFecProtection(asTrack(track), { mode: 'disabled' });

    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'fixed',
      level: 'low',
    });

    // The request is kept for the next sender.
    const republished = new FakeSender();
    track.sender = republished;
    await flush();
    expect(republished.cache.fecProtection?.mode).toBe('disabled');
    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'disabled',
    });
    warn.mockRestore();
  });

  it('stays adaptive when the native module drops the protection', async () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    const track = new FakeTrack();
    const sender = new FakeSender();
    sender.supportsFec = false;
    track.sender = sender;

    await setPublishFecProtection(asTrack(track), { mode: 'disabled' });

    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'adaptive',
    });
    warn.mockRestore();
  });

  it('reports the request once the track gets a sender', async () => {
    const track = new FakeTrack();
    await setPublishFecProtection(asTrack(track), {
      mode: 'minimum',
      level: 'medium',
    });
    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'adaptive',
    });

    track.sender = new FakeSender();
    await flush();
    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'minimum',
      level: 'medium',
    });
  });

  it('is adaptive once the track loses its sender', async () => {
    const track = new FakeTrack();
    track.sender = new FakeSender();
    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'low',
    });

    track.sender = undefined;

    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'adaptive',
    });
  });

  it('is adaptive when a replacement sender rejects the queued request', async () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    const track = new FakeTrack();
    track.sender = new FakeSender();
    await setPublishFecProtection(asTrack(track), {
      mode: 'fixed',
      level: 'low',
    });

    // Unpublished: no sender, so the request is only queued.
    track.sender = undefined;
    await setPublishFecProtection(asTrack(track), { mode: 'disabled' });
    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'adaptive',
    });

    const republished = new FakeSender();
    republished.fail = true;
    track.sender = republished;
    await flush();

    expect(republished.cache.fecProtection).toBeNull();
    expect(getPublishFecProtection(asTrack(track))).toEqual({
      mode: 'adaptive',
    });
    warn.mockRestore();
  });
});
