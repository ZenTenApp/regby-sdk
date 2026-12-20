/** A parsed JSON object: what a nostr.json or a kind 0 content must be before reading a field. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
