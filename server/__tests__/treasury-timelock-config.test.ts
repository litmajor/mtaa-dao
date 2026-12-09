import { describe, expect, it } from 'vitest';
import { ethers } from 'ethers';
import {
  DAO_TIMELOCK_PRESETS,
  resolveChamaTimelockConfig,
  TimelockConfigValidationError,
} from '../config/treasuryTimelockConfig';

describe('resolveChamaTimelockConfig', () => {
  it('resolves DAO type presets with realistic delays instead of a one-size-fits-all 24h default', async () => {
    const harambee = await resolveChamaTimelockConfig({}, { daoType: 'harambee', kesPerUsd: 130 });
    expect(harambee.preset).toBe('harambee');
    expect(harambee.smallTransferLimitCusd).toBe(DAO_TIMELOCK_PRESETS.harambee.smallTransferLimitCusd);
    expect(harambee.smallTransferDelaySeconds).toBe(3600);
    expect(harambee.largeTransferDelaySeconds).toBe(21600);

    const investment = await resolveChamaTimelockConfig({}, { daoType: 'investment', kesPerUsd: 130 });
    expect(investment.smallTransferDelaySeconds).toBe(21600);
    expect(investment.largeTransferDelaySeconds).toBe(172800);
  });

  it('resolves explicit KES small-transfer caps into 18-decimal wei', async () => {
    const resolved = await resolveChamaTimelockConfig(
      {
        smallTransferMode: 'explicit_kes',
        smallTransferLimitKes: 26_000,
        smallTransferDelayHours: 2,
        largeTransferDelayHours: 12,
      },
      { daoType: 'merryGoRound', kesPerUsd: 130 }
    );

    expect(resolved.smallTransferLimitKes).toBe(26_000);
    expect(resolved.smallTransferLimitCusd).toBe(200);
    expect(resolved.smallTransferLimitWei).toBe(ethers.parseUnits('200', 18).toString());
    expect(resolved.smallTransferDelaySeconds).toBe(7200);
    expect(resolved.largeTransferDelaySeconds).toBe(43200);
  });

  it('scales small-transfer cap as a percentage of target pot (cUSD or KES) with floor/ceiling bounds', async () => {
    const scaled = await resolveChamaTimelockConfig(
      {
        smallTransferMode: 'percent_of_target',
        smallTransferPctOfTarget: 20,
        targetAmountKes: 130_000, // 1000 cUSD
        minLimitCusd: 25,
        maxLimitCusd: 500,
      },
      { daoType: 'merryGoRound', kesPerUsd: 130 }
    );

    expect(scaled.targetCusd).toBe(1000);
    expect(scaled.pctOfTarget).toBe(20);
    expect(scaled.smallTransferLimitCusd).toBe(200);
    expect(scaled.smallTransferLimitWei).toBe(ethers.parseUnits('200', 18).toString());

    const floored = await resolveChamaTimelockConfig(
      {
        smallTransferMode: 'percent_of_target',
        smallTransferPctOfTarget: 5,
        targetAmountCusd: 100, // 5% = 5 -> clamped to 10 cUSD floor
      },
      { daoType: 'savings', kesPerUsd: 130 }
    );
    expect(floored.smallTransferLimitCusd).toBe(10);
  });

  it('enforces ChamaTreasury.sol delay bounds and percentage validation', async () => {
    await expect(
      resolveChamaTimelockConfig({ smallTransferDelaySeconds: 1800 }, { kesPerUsd: 130 })
    ).rejects.toThrow(TimelockConfigValidationError);

    await expect(
      resolveChamaTimelockConfig(
        { smallTransferDelayHours: 12, largeTransferDelayHours: 6 },
        { kesPerUsd: 130 }
      )
    ).rejects.toThrow(TimelockConfigValidationError);

    await expect(
      resolveChamaTimelockConfig({ largeTransferDelayHours: 24 * 31 }, { kesPerUsd: 130 })
    ).rejects.toThrow(TimelockConfigValidationError);

    await expect(
      resolveChamaTimelockConfig(
        { smallTransferMode: 'percent_of_target', smallTransferPctOfTarget: 15 },
        { kesPerUsd: 130 }
      )
    ).rejects.toThrow(TimelockConfigValidationError);
  });
});
