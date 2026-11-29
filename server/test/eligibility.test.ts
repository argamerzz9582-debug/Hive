import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEligibility, isRoutable } from '../src/providers/eligibility.js';

// PART 12 A — Tier-A eligibility rules1..10
test('1: anonymous request works → eligible', () => {
  const r = evaluateEligibility({ liveAnonymousOk: true });
  assert.equal(r.state, 'VERIFIED_TIER_A');
  assert.ok(isRoutable(r.state));
});

test('2: API key required → disqualified', () => {
  assert.equal(evaluateEligibility({ authRequired: true }).state, 'DISQUALIFIED');
});

test('3: signup required → disqualified', () => {
  assert.equal(evaluateEligibility({ signupRequired: true }).state, 'DISQUALIFIED');
});

test('4: OAuth required → disqualified', () => {
  assert.equal(evaluateEligibility({ oauthRequired: true }).state, 'DISQUALIFIED');
});

test('5: cookie/session required → disqualified', () => {
  assert.equal(evaluateEligibility({ cookieOrSessionRequired: true }).state, 'DISQUALIFIED');
});

test('6: payment/card required → disqualified', () => {
  assert.equal(evaluateEligibility({ paymentRequired: true }).state, 'DISQUALIFIED');
});

test('7: unclear evidence → needs review, never routed', () => {
  const r = evaluateEligibility({});
  assert.equal(r.state, 'NEEDS_REVIEW');
  assert.ok(!isRoutable(r.state));
});

test('7b: live probe failed → needs review (not routed)', () => {
  const r = evaluateEligibility({ liveAnonymousOk: false });
  assert.equal(r.state, 'NEEDS_REVIEW');
  assert.ok(!isRoutable(r.state));
});

test('8: payment beats live success (never verified)', () => {
  const r = evaluateEligibility({ liveAnonymousOk: true, paymentRequired: true });
  assert.equal(r.state, 'DISQUALIFIED');
});

test('9: prohibited terms → policy restricted', () => {
  const r = evaluateEligibility({ liveAnonymousOk: true, termsRestrictive: true });
  assert.equal(r.state, 'POLICY_RESTRICTED');
  assert.ok(!isRoutable(r.state));
});

test('10: only VERIFIED_TIER_A is routable', () => {
  const states = [
    'VERIFIED_TIER_A',
    'TEMPORARILY_UNAVAILABLE',
    'NEEDS_REVIEW',
    'DISQUALIFIED',
    'POLICY_RESTRICTED',
  ] as const;
  for (const s of states) {
    assert.equal(isRoutable(s), s === 'VERIFIED_TIER_A', s);
  }
});
