import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import { users } from '../../shared/schema';

const WALLET_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const PHONE = /^\+?\d[\d\s-]{7,18}$/;

/** Spellings under which the same phone number may have been stored. */
export function phoneCandidates(ref: string): string[] {
  const compact = ref.replace(/[\s-]/g, '');
  const digits = compact.replace(/^\+/, '');
  const forms = new Set([ref, compact, digits, `+${digits}`]);
  // Kenyan numbers are stored both as 07.. / 01.. and as 2547.. / 2541..
  if (/^0[17]\d{8}$/.test(digits)) {
    forms.add(`254${digits.slice(1)}`);
    forms.add(`+254${digits.slice(1)}`);
  } else if (/^254[17]\d{8}$/.test(digits)) {
    forms.add(`0${digits.slice(3)}`);
  }
  return [...forms];
}

/**
 * Find the single account a person reference points to. The reference may be a
 * user ID, wallet address, email, phone number or username. Returns null when
 * nothing matches, or when more than one account does.
 */
export async function resolveUserRef(ref: string) {
  const value = ref.trim();
  if (!value) return null;

  const [byId] = await db.select().from(users).where(eq(users.id, value)).limit(1);
  if (byId) return byId;

  // A wallet only identifies a person once its owner has proven control of it.
  const condition = WALLET_ADDRESS.test(value)
    ? sql`${users.id} in (
        select ${users.id} from ${users}
          where lower(${users.walletAddress}) = ${value.toLowerCase()} and ${users.walletVerifiedAt} is not null
        union
        select user_id from wallets
          where lower(address) = ${value.toLowerCase()} and verified_at is not null
            and dao_id is null and is_active = true
      )`
    : value.includes('@')
      ? sql`lower(${users.email}) = ${value.toLowerCase()}`
      : PHONE.test(value)
        ? inArray(users.phone, phoneCandidates(value))
        : eq(users.username, value);

  const matches = await db.select().from(users).where(condition).limit(2);
  return matches.length === 1 ? matches[0] : null;
}
