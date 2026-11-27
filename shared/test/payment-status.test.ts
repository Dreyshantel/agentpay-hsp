import { describe, expect, it } from 'vitest';
import { hspStatusAction, isHspPaymentStatus } from '../src/index.ts';

describe('hspStatusAction', () => {
  it('keeps polling for in-flight statuses, including recoverable timeouts', () => {
    expect(hspStatusAction('payment-required')).toBe('keep-polling');
    expect(hspStatusAction('payment-submitted')).toBe('keep-polling');
    expect(hspStatusAction('payment-included')).toBe('keep-polling');
    expect(hspStatusAction('payment-timeout')).toBe('keep-polling');
  });

  it('stops on safe and finalized', () => {
    expect(hspStatusAction('payment-safe')).toBe('stop-success');
    expect(hspStatusAction('payment-finalized')).toBe('stop-success');
  });

  it('stops with failure on payment-failed', () => {
    expect(hspStatusAction('payment-failed')).toBe('stop-failure');
  });

  it('returns undefined for unknown statuses instead of guessing', () => {
    expect(hspStatusAction('payment-success')).toBeUndefined();
    expect(isHspPaymentStatus('payment-success')).toBe(false);
  });
});
