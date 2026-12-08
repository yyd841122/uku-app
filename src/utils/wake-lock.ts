/**
 * Screen Wake Lock Manager (H6).
 * Keeps the screen awake during play-along and count-in, auto-reacquires on
 * tab visibility return, and degrades gracefully with zero errors on unsupported browsers.
 */

interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

interface NavigatorWithWakeLock {
  readonly wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export interface WakeLockManager {
  /** Request screen wake lock. Returns true if acquired, false if unsupported or rejected. */
  acquire(): Promise<boolean>;
  /** Release any held wake lock and stop auto-reacquire on visibilitychange. */
  release(): Promise<void>;
  /** Whether a wake lock sentinel is currently held and active. */
  isActive(): boolean;
  /** Release resources and remove DOM listeners (call on unmount). */
  dispose(): void;
}

export function createWakeLockManager(): WakeLockManager {
  let sentinel: WakeLockSentinelLike | null = null;
  let desired = false;
  let listenerAttached = false;

  const handleSentinelRelease = () => {
    sentinel = null;
  };

  const requestLockInternal = async (): Promise<boolean> => {
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as unknown as NavigatorWithWakeLock;
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
      return false;
    }

    if (sentinel && !sentinel.released) {
      return true;
    }

    try {
      const next = await nav.wakeLock.request('screen');
      if (!desired) {
        // Released while request was in flight
        await next.release().catch(() => {});
        return false;
      }
      sentinel = next;
      sentinel.addEventListener?.('release', handleSentinelRelease);
      return true;
    } catch {
      sentinel = null;
      return false;
    }
  };

  const handleVisibilityChange = () => {
    if (
      desired &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      (!sentinel || sentinel.released)
    ) {
      void requestLockInternal();
    }
  };

  const attachVisibilityListener = () => {
    if (listenerAttached || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', handleVisibilityChange);
    listenerAttached = true;
  };

  const detachVisibilityListener = () => {
    if (!listenerAttached || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    listenerAttached = false;
  };

  const acquire = async (): Promise<boolean> => {
    desired = true;
    attachVisibilityListener();
    return requestLockInternal();
  };

  const release = async (): Promise<void> => {
    desired = false;
    detachVisibilityListener();
    const current = sentinel;
    sentinel = null;
    if (current) {
      current.removeEventListener?.('release', handleSentinelRelease);
      try {
        await current.release();
      } catch {
        // Ignore DOMException if already released by the browser
      }
    }
  };

  const isActive = (): boolean => {
    return sentinel !== null && !sentinel.released;
  };

  const dispose = (): void => {
    void release();
  };

  return {
    acquire,
    release,
    isActive,
    dispose,
  };
}
