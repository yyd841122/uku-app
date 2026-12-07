import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicEngine } from '../../engine/mic/mic-manager';

describe('MicEngine async start/stop race safety', () => {
  const originalMediaDevices = navigator.mediaDevices;

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    vi.restoreAllMocks();
  });

  it('releases MediaStream tracks and stays idle if stop() is called while getUserMedia is pending', async () => {
    let resolveStream!: (stream: MediaStream) => void;
    const pendingStreamPromise = new Promise<MediaStream>((resolve) => {
      resolveStream = resolve;
    });

    const getUserMediaMock = vi.fn().mockReturnValue(pendingStreamPromise);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });

    const trackStopMock = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: trackStopMock }],
    } as unknown as MediaStream;

    const engine = new MicEngine();
    const startPromise = engine.start();
    expect(engine.status).toBe('requesting');

    // User stops / unmounts before getUserMedia resolves
    engine.stop();
    expect(engine.status).toBe('idle');

    // Now getUserMedia finally resolves
    resolveStream(fakeStream);
    await startPromise;

    expect(trackStopMock).toHaveBeenCalledTimes(1);
    expect(engine.status).toBe('idle');
  });

  it('does not overwrite idle status if getUserMedia rejects after stop()', async () => {
    let rejectStream!: (err: unknown) => void;
    const pendingStreamPromise = new Promise<MediaStream>((_resolve, reject) => {
      rejectStream = reject;
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockReturnValue(pendingStreamPromise) },
    });

    const engine = new MicEngine();
    const startPromise = engine.start();
    engine.stop();
    expect(engine.status).toBe('idle');

    rejectStream({ name: 'NotAllowedError', message: 'denied' });
    await startPromise;

    expect(engine.status).toBe('idle');
    expect(engine.errorMessage).toBeNull();
  });
});
