import { sql } from 'drizzle-orm';

/**
 * One M-Pesa receipt pays one thing. A reference typed in as proof of a payout must not already be proof of
 * another: a rotation cycle, a ledger withdrawal, or a Daraja payout receipt. Matching ignores case and
 * surrounding spaces, and is global, because receipt codes are unique across all of M-Pesa.
 *
 * `tx` may be a transaction or the db handle. Pass the row being written as `except` so retrying the same
 * request with the same reference stays harmless.
 */
export type ReferenceOwner = { kind: 'rotation_cycle' | 'withdrawal' | 'daraja_payout'; id: string };

export const normalizeReference = (ref: string) => String(ref || '').trim().toLowerCase();

export async function findReferenceOwner(
  tx: { execute: (q: any) => Promise<any> },
  reference: string,
  except: Partial<Record<ReferenceOwner['kind'], string>> = {}
): Promise<ReferenceOwner | null> {
  const ref = normalizeReference(reference);
  if (!ref) return null;
  const res = await tx.execute(sql`
    SELECT 'rotation_cycle' AS kind, id::text AS id FROM dao_rotation_cycles
      WHERE lower(btrim(payment_reference)) = ${ref} AND id::text IS DISTINCT FROM ${except.rotation_cycle ?? null}
    UNION ALL
    SELECT 'withdrawal', id::text FROM treasury_withdrawals
      WHERE lower(btrim(evidence_reference)) = ${ref} AND id::text IS DISTINCT FROM ${except.withdrawal ?? null}
    UNION ALL
    SELECT 'daraja_payout', id::text FROM dao_rotation_payouts
      WHERE lower(btrim(callback_metadata->>'transactionReceipt')) = ${ref} AND id::text IS DISTINCT FROM ${except.daraja_payout ?? null}
    LIMIT 1
  `);
  const row = (res.rows ?? res)[0];
  return row ? { kind: row.kind, id: row.id } : null;
}
