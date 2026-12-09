import { DAO_TIMELOCK_PRESETS } from './treasuryTimelockConfig';

export const DAO_TYPE_CONFIG: Record<string, any> = {
  harambee: {
    label: 'Harambee / Emergency Fund',
    description: 'Collect fast for an urgent need, pay out once, then close',
    modules: ['basic-treasury'],
    smartDefaults: { governanceModel: '1-person-1-vote', quorum: 51, votingPeriod: '24h' },
    timelockDefaults: DAO_TIMELOCK_PRESETS.harambee,
    multisigRange: [1, 2],
    defaultDuration: 14,
    durationRange: [7, 30],
    features: { autoClose: true, singleDisbursement: true, urgencyMode: true }
  },
  shortTerm: {
    label: 'Short-Term Savings',
    description: 'Save toward a goal over 1-3 months',
    modules: ['basic-treasury', 'milestones'],
    smartDefaults: { governanceModel: '1-person-1-vote', quorum: 50, votingPeriod: '3d' },
    timelockDefaults: DAO_TIMELOCK_PRESETS.shortTerm,
    multisigRange: [2, 3],
    defaultDuration: 60,
    durationRange: [30, 90],
    features: { milestones: true, progressTracking: true, partialWithdrawal: true }
  },
  savings: {
    label: 'Savings Group',
    description: 'Ongoing contributions and withdrawals',
    modules: ['basic-treasury'],
    smartDefaults: { governanceModel: '1-person-1-vote', quorum: 50, votingPeriod: '7d' },
    timelockDefaults: DAO_TIMELOCK_PRESETS.savings,
    multisigRange: [2, 3],
    durationRequired: false,
    features: { recurringDeposits: true, withdrawalRequests: true }
  },
  merryGoRound: {
    label: 'Merry-Go-Round',
    description: 'Rotate payouts in a fixed order (rotating savings)',
    modules: ['rotation', 'basic-treasury'],
    smartDefaults: { governanceModel: '1-person-1-vote', quorum: 51, votingPeriod: '3d' },
    timelockDefaults: DAO_TIMELOCK_PRESETS.merryGoRound,
    multisigRange: [2, 3],
    durationRequired: false,
    features: { rotationSchedule: true, payoutOrder: true }
  },
  community: {
    label: 'Community Group',
    description: 'Governance and treasury for ongoing decisions',
    modules: ['basic-treasury', 'governance'],
    smartDefaults: { governanceModel: '1-person-1-vote', quorum: 60, votingPeriod: '7d' },
    timelockDefaults: DAO_TIMELOCK_PRESETS.community,
    multisigRange: [2, 4],
    durationRequired: false,
    features: { proposals: true, elections: true, committees: true }
  },
  investment: {
    label: 'Investment Club',
    description: 'Weighted stakes, returns tracking, reporting',
    modules: ['basic-treasury', 'investments', 'reporting'],
    smartDefaults: { governanceModel: 'weighted-stake', quorum: 60, votingPeriod: '7d' },
    timelockDefaults: DAO_TIMELOCK_PRESETS.investment,
    multisigRange: [2, 4],
    durationRequired: false,
    features: { portfolioTracking: true, dividendDistribution: true, performanceReports: true }
  }
};
