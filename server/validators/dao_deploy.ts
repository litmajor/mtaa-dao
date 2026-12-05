import { z } from 'zod';

const ethAddress = z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Invalid Ethereum address');
const uuidOrAddress = z.union([ethAddress, z.string().uuid()]);
// A person: user ID, wallet address, email, phone number or username.
const userRef = z.string().trim().min(1).max(200);

export const daoDataSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  daoType: z.string().min(1),
  category: z.string().optional(),
  causeTags: z.array(z.string()).optional(),
  primaryCause: z.string().optional(),
  treasuryType: z.enum(['cusd', 'dual', 'custom']).optional(),
  customTokenAddress: ethAddress.optional(),
  durationDays: z.number().int().positive().optional(),
  rotationFrequency: z.enum(['weekly', 'monthly', 'quarterly']).optional(),
  rotationContributionAmountKes: z.number().int().positive().max(2_147_483_647).optional(),
});

export const daoDeploySchema = z.object({
  daoData: daoDataSchema,
  // The founder is always the signed-in user. A wallet is optional and can be
  // linked to the profile later.
  founderWallet: z.string().max(200).optional(),
  invitedMembers: z.array(userRef).max(500).optional(),
  selectedElders: z.array(userRef).min(1).max(20),
  multisig: z
    .object({
      enabled: z.boolean().optional(),
      signers: z.array(uuidOrAddress).optional(),
      requiredSignatures: z.number().int().min(1).max(10).optional(),
      contractAddress: ethAddress.optional(),
    })
    .optional(),
});

export type DaoDeploySchema = typeof daoDeploySchema;
