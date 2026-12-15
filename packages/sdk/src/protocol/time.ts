/** The two clocks the protocol mixes: epoch ms on the device, unix seconds on the wire. */

/** The device clock, read on every call so test fake timers installed later still apply. */
export const systemClock = (): number => Date.now();

export function unixSeconds(ms: number): number {
  return Math.floor(ms / 1000);
}
