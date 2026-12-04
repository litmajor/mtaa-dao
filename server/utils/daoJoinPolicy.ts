/**
 * Decides what self-service joining may create. Invite-only DAOs need an invite
 * token; private DAOs need approval, so the membership starts as pending.
 */
export function selfJoinStatus(dao: {
  access: string | null;
  inviteOnly: boolean | null;
  isPublic: boolean | null;
}): 'approved' | 'pending' | null {
  if (dao.inviteOnly) return null;
  return dao.access === 'private' || dao.isPublic === false ? 'pending' : 'approved';
}
