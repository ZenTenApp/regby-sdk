import { describe, expect, it } from 'vitest';

import { DEFAULT_MAX_TEXT_JSON_BYTES, DEFAULT_RELAY_LIMITS, fitsRelays, measureMaxTextJsonBytes } from '../src/index';

describe('fitsRelays', () => {
  // The shipped constant spares every app the measuring; this keeps it honest.
  it('ships the threshold the reference limits measure to', () => {
    expect(measureMaxTextJsonBytes(DEFAULT_RELAY_LIMITS)).toBe(DEFAULT_MAX_TEXT_JSON_BYTES);
  });

  it('measures other limits on demand', () => {
    const roomy = { maxEventBytes: 8192, brokerClientName: 'regby-middleware' };
    expect(fitsRelays('x'.repeat(1026))).toBe(false);
    expect(fitsRelays('x'.repeat(1026), roomy)).toBe(true);
  });

  it('counts a longer broker client name against the text', () => {
    const named = { maxEventBytes: 4096, brokerClientName: 'x'.repeat(200) };
    expect(measureMaxTextJsonBytes(named)).toBeLessThan(DEFAULT_MAX_TEXT_JSON_BYTES);
  });
});
