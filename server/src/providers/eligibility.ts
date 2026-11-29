import type { EligibilityState, EvidenceFlags } from './types.js';

/**
 * Strict Tier-A eligibility rules (PART 6 of the master prompt).
 * A provider may only be routed when the state is VERIFIED_TIER_A —
 * which requires a real anonymous inference success (liveAnonymousOk).
 */
export function evaluateEligibility(e: EvidenceFlags): {
  state: EligibilityState;
  reason: string;
} {
  if (e.paymentRequired) {
    return { state: 'DISQUALIFIED', reason: 'payment or card required' };
  }
  if (e.authRequired) {
    return { state: 'DISQUALIFIED', reason: 'API key/credential required' };
  }
  if (e.signupRequired) {
    return { state: 'DISQUALIFIED', reason: 'account signup required' };
  }
  if (e.oauthRequired) {
    return { state: 'DISQUALIFIED', reason: 'OAuth/login required' };
  }
  if (e.cookieOrSessionRequired) {
    return { state: 'DISQUALIFIED', reason: 'cookie/session required' };
  }
  if (e.termsRestrictive) {
    return { state: 'POLICY_RESTRICTED', reason: 'provider terms restrict this use' };
  }
  if (e.liveAnonymousOk === true) {
    return { state: 'VERIFIED_TIER_A', reason: 'anonymous inference request succeeded' };
  }
  if (e.liveAnonymousOk === false) {
    return { state: 'NEEDS_REVIEW', reason: 'live probe did not succeed' };
  }
  return { state: 'NEEDS_REVIEW', reason: 'evidence incomplete — live verification missing' };
}

export function isRoutable(state: EligibilityState): boolean {
  return state === 'VERIFIED_TIER_A';
}

export function assertRoutable(state: EligibilityState, providerId: string): void {
  if (!isRoutable(state)) {
    throw new Error(`provider ${providerId} is not VERIFIED_TIER_A (state=${state})`);
  }
}
