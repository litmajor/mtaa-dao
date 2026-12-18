import { describe, it, expect } from 'vitest';
import { FEATURES, isFeatureAccessible, type UnlockAction } from '../../shared/config/features';

describe('isFeatureAccessible honours locked presentation', () => {
  it('a locked feature that unlocks via Advanced Mode needs Advanced Mode', () => {
    // staking is locked for okedi with unlock toggle_advanced_mode and requiresAdvancedMode=false
    expect(FEATURES['staking'].requiresAdvancedMode).toBe(false);
    expect(isFeatureAccessible('staking', 'okedi', false)).toEqual({ accessible: false, reason: 'advanced_mode_required' });
    expect(isFeatureAccessible('staking', 'okedi', true).accessible).toBe(true);
  });

  it('every locked + toggle_advanced_mode feature follows the same rule for each locked persona', () => {
    for (const [id, f] of Object.entries(FEATURES)) {
      if (f.unlock?.action !== 'toggle_advanced_mode') continue;
      for (const persona of ['okedi', 'yuki', 'amara'] as const) {
        if (f.presentation[persona] !== 'locked') continue;
        expect(isFeatureAccessible(id, persona, false).accessible, `${id}/${persona} off`).toBe(false);
        expect(isFeatureAccessible(id, persona, true).accessible, `${id}/${persona} on`).toBe(true);
      }
    }
  });

  it('a KYC lock stays closed unless the unlock is reported complete', () => {
    expect(isFeatureAccessible('payment.high_value', 'okedi', true)).toEqual({ accessible: false, reason: 'kyc_required' });
    const done = new Set<UnlockAction>(['complete_kyc']);
    expect(isFeatureAccessible('payment.high_value', 'okedi', false, done).accessible).toBe(true);
  });

  it('visible features and hidden features behave as before', () => {
    expect(isFeatureAccessible('wallet.basic', 'okedi', false).accessible).toBe(true);
    expect(isFeatureAccessible('treasury.multisig', 'okedi', false).accessible).toBe(false);
    expect(isFeatureAccessible('no.such.feature', 'okedi', true).reason).toBe('unknown_feature');
  });

  it('flags locked features that have no unlock path (needs a product decision)', () => {
    const noPath = Object.entries(FEATURES)
      .filter(([, f]) => Object.values(f.presentation).includes('locked') && !f.unlock)
      .map(([id]) => id)
      .sort();
    // Known and unresolved: these render as locked but tell the user nothing about unlocking.
    expect(noPath).toEqual(['notifications.telegram', 'payment.record']);
  });
});
