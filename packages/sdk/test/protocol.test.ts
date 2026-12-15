import { describe, expect, it } from 'vitest';

import {
  CODE_TAG,
  FAILURE_INTENTS,
  MAX_CONTENT_CHARS,
  assertRequestable,
  codeExpiresAt,
  displayableContent,
  formatCode,
  isBlankContent,
  isCode,
  isFailureFor,
  normalizeCode,
  parseCodeRequest,
  parseRedeem,
  readRequestIntent,
} from '../src/index';

describe('normalizeCode', () => {
  it.each([
    ['42891337', '42891337'],
    ['42 89 13 37', '42891337'],
    [' 42891337\n', '42891337'],
    ['42 89 13 37', '42891337'],
  ])('accepts %j', (input, expected) => {
    expect(normalizeCode(input)).toBe(expected);
  });

  it.each(['4289133', '428913370', '2026-09-21', '12.345.678', 'abcdefgh', ''])('refuses %j', (input) => {
    expect(normalizeCode(input)).toBeNull();
  });

  it.each([
    [42891337, '42891337'],
    [1234567, '01234567'],
    [0, '00000000'],
    [99999999, '99999999'],
  ])('takes the number %j, padded', (input, expected) => {
    expect(normalizeCode(input)).toBe(expected);
  });

  it.each([100000000, -1, 4289133.7, Number.NaN, Number.POSITIVE_INFINITY])('refuses the number %j', (input) => {
    expect(normalizeCode(input)).toBeNull();
  });

  // `\s` matches U+FEFF; refusing hidden characters first keeps it from being laundered.
  it.each(['﻿42891337', '4289​1337', '42891337‮'])('refuses hidden characters in %j', (input) => {
    expect(normalizeCode(input)).toBeNull();
  });
});

describe('isCode', () => {
  it('takes only the exact wire form', () => {
    expect(isCode('42891337')).toBe(true);
    expect(isCode('42 891337')).toBe(false);
    expect(isCode(' 42891337')).toBe(false);
  });
});

describe('formatCode', () => {
  it('shows four pairs', () => {
    expect(formatCode('42891337')).toBe('42 89 13 37');
  });
});

describe('assertRequestable', () => {
  it('accepts multi-line text', () => {
    expect(() => assertRequestable('line one\n\tline two\r\n')).not.toThrow();
  });

  it.each(['', '   '])('accepts empty content %j', (content) => {
    expect(() => assertRequestable(content)).not.toThrow();
  });

  // 1025 ASCII characters is the last length whose wrapped event 5 stays inside 4096 bytes.
  it('accepts a text whose largest reply fits the relays', () => {
    expect(() => assertRequestable('x'.repeat(1025))).not.toThrow();
  });

  it.each([
    ['too-long', 'x'.repeat(1026)],
    ['too-long', '😀'.repeat(300)],
    // A line break takes two JSON bytes.
    ['too-long', 'a\n'.repeat(500)],
    ['too-long', 'x'.repeat(4097)],
    ['binary', 'a\u0000b'],
    ['binary', 'bad � byte'],
  ])('refuses %s', (reason, content) => {
    expect(() => assertRequestable(content)).toThrow(expect.objectContaining({ reason }));
  });
});

describe('isBlankContent', () => {
  it.each(['', '   ', '\n\t'])('treats %j as blank', (content) => {
    expect(isBlankContent(content)).toBe(true);
  });

  it('keeps text with surrounding space', () => {
    expect(isBlankContent(' a ')).toBe(false);
  });
});

describe('displayableContent', () => {
  it('strips bidi overrides and reports it', () => {
    expect(displayableContent('pay ‮evil')).toEqual({ text: 'pay evil', hadHidden: true });
  });

  it('keeps line breaks and tabs', () => {
    expect(displayableContent('a\n\tb')).toEqual({ text: 'a\n\tb', hadHidden: false });
  });
});

describe('codeExpiresAt', () => {
  // Broker clock 1000 s, reply received at local 5_000_000 ms. Each case is
  // one second short of the broker's window, covering its whole-second floor.
  const brokerNow = 1000;
  const receivedAt = 5_000_000;

  it.each([
    ['in sync', 1000, 59],
    ['device ahead within skew', 1020, 79],
    ['device behind within skew', 980, 39],
    ['device far ahead: re-anchored to broker now', 1100, 59],
    ['device far behind: capped at broker now - skew', 900, 29],
  ])('%s', (_, requestCreatedAt, secondsLeft) => {
    expect(codeExpiresAt(requestCreatedAt, brokerNow, receivedAt)).toBe(receivedAt + secondsLeft * 1000);
  });

  it("uses the broker's own skew", () => {
    expect(codeExpiresAt(900, brokerNow, receivedAt, 10)).toBe(receivedAt + 49 * 1000);
  });
});

describe('intents', () => {
  it('pairs each failure with its request', () => {
    expect(isFailureFor('request_regby_code', 'regby_code_busy')).toBe(true);
    expect(isFailureFor('request_regby_content', 'regby_code_busy')).toBe(false);
    expect(isFailureFor('request_regby_content', 'regby_code_expired')).toBe(true);
  });

  // The broker must not send a failure clients do not know: this list is the contract.
  it('knows every failure the reference broker sends', () => {
    expect([...FAILURE_INTENTS.request_regby_content, ...FAILURE_INTENTS.request_regby_code].sort()).toEqual(
      [
        'regby_code_not_found',
        'regby_code_expired',
        'regby_code_already_redeemed',
        'regby_code_locked',
        'regby_code_busy',
      ].sort(),
    );
  });
});

describe('readRequestIntent', () => {
  it('reads a known i tag', () => {
    expect(readRequestIntent([['p', 'x'], ['i', 'request_regby_code'], ['e', 'y']])).toBe('request_regby_code');
    expect(readRequestIntent([['i', 'request_regby_content']])).toBe('request_regby_content');
  });

  it('refuses unknown, absent, outbound and pre-rename intents', () => {
    const refused = ['bogus', 'regby_code', 'regby_content', 'regby_content_delivered', 'regby_conflict', 'request_code', 'uri'];
    for (const intent of refused) expect(readRequestIntent([['i', intent]]), intent).toBeNull();
    expect(readRequestIntent([])).toBeNull();
  });
});

describe('parseCodeRequest', () => {
  it('carries any text, verbatim', () => {
    const texts = ['defito://base/0xabc&amount=USDT:1', 'javascript:alert(1)', 'café ☕', 'line one\r\nline two\n', '  padded  ', ''];
    for (const content of texts) {
      expect(parseCodeRequest(content)).toEqual({ ok: true, message: { intent: 'request_regby_code', content } });
    }
  });

  it('drops a text whose largest reply would not fit', () => {
    expect(parseCodeRequest('x'.repeat(1025)).ok).toBe(true);
    expect(parseCodeRequest('x'.repeat(1026))).toEqual({ ok: false, reason: 'too-long' });
    expect(parseCodeRequest('x'.repeat(MAX_CONTENT_CHARS + 1))).toEqual({ ok: false, reason: 'too-long' });
  });

  it('drops bytes but never text', () => {
    const png = new TextDecoder().decode(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
    expect(parseCodeRequest(png)).toEqual({ ok: false, reason: 'binary' });
    for (const content of ['a\r\nb\t\u000B\u000C', 'café ☕ 日本', 'x=%00']) expect(parseCodeRequest(content).ok).toBe(true);
  });
});

describe('parseRedeem', () => {
  it('reads the first code tag, trimmed', () => {
    expect(parseRedeem([[CODE_TAG, ' 42891337 '], [CODE_TAG, '12345678']])).toEqual({
      ok: true,
      message: { intent: 'request_regby_content', code: '42891337' },
    });
  });

  it('drops a redeem without a good code, silently', () => {
    const cases: string[][][] = [
      [],
      [[CODE_TAG]],
      ...['4289133', '428913377', '42a91337', '', '1234567.', '4289\u00001337'].map((code) => [[CODE_TAG, code]]),
    ];
    for (const tags of cases) expect(parseRedeem(tags)).toEqual({ ok: false, reason: 'silent' });
  });
});
