import { jobQueueService } from '../services/jobQueueService';
import { db } from '../db';
import { eq } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { multisigCreationJobs } from '../../shared/schema';

const logger = Logger.getLogger();

// Register processor for multisig-deploy jobs
jobQueueService.registerProcessor('multisig-deploy', async (job: any) => {
  const { jobId } = job.data || {};
  // On-chain multisig deployment is not implemented. This worker used to simulate one
  // (SIM- addresses marked "completed"). It now fails the job honestly and writes nothing,
  // so no placeholder can be mistaken for a deployed contract.
  const message = 'On-chain multisig deployment is not available yet';
  logger.warn(`[MultisigWorker] Job ${jobId} not executed: ${message}`);
  await db.update(multisigCreationJobs).set({ status: 'failed', updatedAt: new Date() }).where(eq(multisigCreationJobs.jobId, jobId));
  const error = new Error(message);
  await jobQueueService.setJobError(job.id, error);
  throw error;
});
