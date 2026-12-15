/**
 * Character classes the protocol cares about. The broker never judges what
 * a text says; it refuses only bytes. Displaying a text safely, and judging
 * it, is the receiving app's job.
 */

/**
 * Decrypted content that is bytes, not text: C0 controls other than the
 * whitespace ones (tab, LF, VT, FF, CR), plus U+FFFD, which a lenient UTF-8
 * decode leaves where a byte sequence was not text. The broker drops a code
 * request that matches.
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const BINARY_RE = /[\u0000-\u0008\u000E-\u001F\uFFFD]/;

/** Hidden and bidi characters used to spoof displayed text. */
const HIDDEN_CHARS = '\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF';
const HIDDEN_TEST_RE = new RegExp(`[${HIDDEN_CHARS}]`);
const HIDDEN_ALL_RE = new RegExp(`[${HIDDEN_CHARS}]`, 'g');

/** Whether `text` carries bytes the broker refuses. */
export function isBinaryText(text: string): boolean {
  return BINARY_RE.test(text);
}

/** Whether `text` holds a hidden or bidi character. */
export function hasHiddenChars(text: string): boolean {
  return HIDDEN_TEST_RE.test(text);
}

/**
 * Redeemed content as it is safe to display, and whether anything was taken
 * out. Line breaks and tabs stay. Copy and parse the original, not this.
 */
export function displayableContent(content: string): { text: string; hadHidden: boolean } {
  const text = content.replace(HIDDEN_ALL_RE, '');
  return { text, hadHidden: text.length !== content.length };
}

/** Whether content has nothing to show; whitespace-only counts. */
export function isBlankContent(content: string): boolean {
  return content.trim() === '';
}

let encoder: TextEncoder | null = null;

/** UTF-8 byte length: what relays measure. The encoder is made on first use. */
export function utf8Length(text: string): number {
  encoder ??= new TextEncoder();
  return encoder.encode(text).length;
}
