import { describe, expect, it } from 'vitest';
import {
  IllegalTransitionError,
  PAYMENT_STATES,
  canTransition,
  isTerminal,
  stateForHspStatus,
  transition,
  type PaymentState,
} from '../src/orchestrator/state-machine.ts';

describe('payment state machine', () => {
  it('allows the full happy path from request to settlement', () => {
    const path: PaymentState[] = [
      'REQUESTED',
      'TERMS_RECEIVED',
      'PROPOSED',
      'APPROVED',
      'ORDER_CREATED',
      'PREPARED',
      'SIGNED',
      'FINALIZED',
      'SUBMITTED',
      'SAFE',
      'CONFIRMED',
      'SETTLED',
    ];
    let state = path[0]!;
    for (const next of path.slice(1)) state = transition(state, next);
    expect(state).toBe('SETTLED');
  });

  it('routes big payments through human review', () => {
    expect(canTransition('PROPOSED', 'AWAITING_HUMAN')).toBe(true);
    expect(canTransition('AWAITING_HUMAN', 'APPROVED')).toBe(true);
    expect(canTransition('AWAITING_HUMAN', 'ORDER_CREATED')).toBe(false);
  });

  it('re-prepares after an expired quote, before submission only', () => {
    expect(canTransition('PREPARED', 'PREPARED')).toBe(true);
    expect(canTransition('SIGNED', 'PREPARED')).toBe(true);
    expect(canTransition('FINALIZED', 'PREPARED')).toBe(true);
    expect(canTransition('SUBMITTED', 'PREPARED')).toBe(false);
  });

  it('cannot skip signing or cancel after the Gateway has it', () => {
    expect(() => transition('PREPARED', 'SUBMITTED')).toThrow(IllegalTransitionError);
    expect(() => transition('APPROVED', 'SIGNED')).toThrow(IllegalTransitionError);
    expect(canTransition('FINALIZED', 'CANCELLED')).toBe(true);
    expect(canTransition('SUBMITTED', 'CANCELLED')).toBe(false);
  });

  it('cannot approve a policy rejection', () => {
    expect(isTerminal('POLICY_REJECTED')).toBe(true);
    expect(() => transition('POLICY_REJECTED', 'APPROVED')).toThrow(IllegalTransitionError);
  });

  it('has exactly four terminal states', () => {
    expect(PAYMENT_STATES.filter(isTerminal).sort()).toEqual(
      ['CANCELLED', 'FAILED', 'POLICY_REJECTED', 'SETTLED'].sort(),
    );
  });
});

describe('stateForHspStatus', () => {
  it('maps HSP statuses as the guide defines them', () => {
    expect(stateForHspStatus('payment-submitted', { pendingTooLong: false })).toBe('SUBMITTED');
    expect(stateForHspStatus('payment-timeout', { pendingTooLong: false })).toBe('SUBMITTED');
    expect(stateForHspStatus('payment-included', { pendingTooLong: true })).toBe(
      'PENDING_CONFIRMATION',
    );
    expect(stateForHspStatus('payment-safe', { pendingTooLong: false })).toBe('SAFE');
    expect(stateForHspStatus('payment-finalized', { pendingTooLong: false })).toBe('CONFIRMED');
    expect(stateForHspStatus('payment-failed', { pendingTooLong: false })).toBe('FAILED');
  });

  it('returns undefined for statuses it does not know', () => {
    expect(stateForHspStatus('payment-success', { pendingTooLong: false })).toBeUndefined();
  });
});
