/** The code: exactly eight decimal digits, carried only in the `regby_code` tag. */
import { CODE_LENGTH, CODE_SPACE } from './constants';
import { hasHiddenChars } from './text';

const CODE_RE = new RegExp(`^\\d{${CODE_LENGTH}}$`);

/** Whether `value` is exactly the wire form of a code. */
export function isCode(value: string): boolean {
  return CODE_RE.test(value);
}

/**
 * The bare digits of a code, or null. A string is a typed or pasted code:
 * whitespace is the only separator tolerated, because merchant screens show
 * the code as spaced pairs; a dash or dot would let a pasted date read as a
 * code. Hidden characters are refused before stripping, since `\s` also
 * matches U+FEFF and would launder it into a clean-looking code.
 *
 * A number has no leading zeros to keep, so 1234567 is the code 01234567.
 * That also hides a digit left out, so pass what a person typed as a string.
 */
export function normalizeCode(input: string | number): string | null {
  if (typeof input === 'number') {
    return Number.isSafeInteger(input) && input >= 0 && input < CODE_SPACE ? String(input).padStart(CODE_LENGTH, '0') : null;
  }
  if (hasHiddenChars(input)) return null;
  const digits = input.replace(/\s+/g, '');
  return isCode(digits) ? digits : null;
}

/** The code as merchant screens show it: four pairs. */
export function formatCode(code: string): string {
  return code.replace(/(\d{2})(?=\d)/g, '$1 ');
}
