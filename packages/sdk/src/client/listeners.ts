/**
 * Calls into the app's listeners from the SDK. A listener is the app's code:
 * one that throws must neither starve the listeners after it (React's among
 * them) nor turn into an unhandled rejection inside the SDK's own promise
 * chains. Its error is raised again on a task of its own, where the platform
 * reports it as it does for a DOM event listener.
 */

/** Call every listener in turn, whatever any of them throws. */
export function notifyAll(listeners: Iterable<() => void>): void {
  for (const listener of [...listeners]) callListener(listener);
}

/** Call one listener; what it throws is raised on a task of its own. */
export function callListener(listener: () => void): void {
  try {
    listener();
  } catch (err) {
    setTimeout(() => {
      throw err;
    }, 0);
  }
}
