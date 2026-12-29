import type { Request, Response } from 'express';
import { db } from '../db';
import { daoInvitations, daoMemberships, users, daos } from '../../shared/schema';
import { eq, and } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { EmailService } from '../services/emailService';

const logger = new Logger('invitation-service');

/**
 * Generate a secure invite token
 */
function generateInviteToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Create an invitation for a DAO member
 */
export async function createInvitation(
  daoId: string,
  invitedBy: string,
  invitedEmail?: string,
  invitedPhone?: string,
  recipientUserId?: string,
  role: string = 'member',
  isPeerInvite: boolean = false
) {
  try {
    if (!invitedEmail && !invitedPhone && !recipientUserId) {
      throw new Error('Must provide email, phone, or recipient user ID');
    }

    const inviteLink = generateInviteToken();
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30); // 30 days expiry

    const [invitation] = await db
      .insert(daoInvitations)
      .values({
        id: uuidv4(),
        daoId,
        invitedBy,
        invitedEmail,
        invitedPhone,
        recipientUserId,
        role,
        inviteLink,
        status: 'pending',
        expiresAt,
        isPeerInvite,
        createdAt: new Date(),
        updatedAt: new Date()
      })
      .returning();

    logger.info(`Invitation created: ${invitation.id} for ${invitedEmail || invitedPhone}`);
    return invitation;
  } catch (err) {
    logger.error(`Error creating invitation: ${err}`);
    throw err;
  }
}

/**
 * Send invitation email
 */
export async function sendInvitationEmail(
  invitationId: string,
  daoName: string,
  inviterName: string,
  appBaseUrl: string
) {
  try {
    const invitation = await db
      .select()
      .from(daoInvitations)
      .where(eq(daoInvitations.id, invitationId))
      .then(rows => rows[0]);

    if (!invitation || !invitation.invitedEmail) {
      throw new Error('Invitation not found or no email address');
    }

    const inviteUrl = `${appBaseUrl}/invite/${invitation.inviteLink}`;

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2>You're invited to join "${daoName}"! 🎉</h2>
        
        <p>Hi there,</p>
        
        <p><strong>${inviterName}</strong> has invited you to join <strong>"${daoName}"</strong> DAO.</p>
        
        <div style="background-color: #f5f5f5; padding: 20px; border-radius: 8px; margin: 20px 0;">
          <h3>${daoName}</h3>
          <p><strong>Role:</strong> ${invitation.role}</p>
          <p><strong>Type:</strong> Community-Managed Fund</p>
          <p>Join and start collaborating with your community today!</p>
        </div>
        
        <p>
          <a href="${inviteUrl}" style="background-color: #10b981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
            Accept Invite
          </a>
        </p>
        
        <p style="color: #666; font-size: 12px;">
          This invite link expires in 30 days.<br>
          If you don't recognize this invitation, you can safely ignore this email.
        </p>
      </div>
    `;

    await EmailService.send({
      to: invitation.invitedEmail,
      subject: `${inviterName} invited you to join ${daoName}`,
      html: htmlContent
    });

    logger.info(`Invitation email sent to ${invitation.invitedEmail}`);
  } catch (err) {
    logger.error(`Error sending invitation email: ${err}`);
    // Don't throw - invitation still created, just email failed
  }
}

/**
 * Accept an invitation
 */
export async function acceptInvitation(
  inviteToken: string,
  userId: string
) {
  const result = await db.transaction(async (tx) => {
    const [invitation] = await tx.select()
      .from(daoInvitations)
      .where(eq(daoInvitations.inviteLink, inviteToken))
      .for('update')
      .limit(1);

    if (!invitation) throw new Error('Invalid invitation');
    if (invitation.status === 'revoked') throw new Error('Invitation has been revoked');
    if (invitation.status === 'rejected') throw new Error('Invitation has already been rejected');
    if (invitation.status === 'accepted') throw new Error('Invitation has already been used');
    if (invitation.status !== 'pending') throw new Error(`Invitation already ${invitation.status}`);
    if (invitation.expiresAt && new Date() > new Date(invitation.expiresAt)) {
      await tx.update(daoInvitations).set({ status: 'expired', updatedAt: new Date() })
        .where(eq(daoInvitations.id, invitation.id));
      return null;
    }

    const [user] = await tx.select({
      id: users.id,
      email: users.email,
      phone: users.phone,
    }).from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw new Error('Authenticated account not found');

    if (invitation.recipientUserId && invitation.recipientUserId !== userId) {
      throw new Error('This invitation belongs to a different account');
    }
    if (invitation.invitedEmail &&
        (!user.email || user.email.trim().toLowerCase() !== invitation.invitedEmail.trim().toLowerCase())) {
      throw new Error('This invitation was sent to a different email address');
    }
    if (invitation.invitedPhone) {
      const normalize = (value: string) => value.replace(/\D/g, '').replace(/^0/, '254');
      if (!user.phone || normalize(user.phone) !== normalize(invitation.invitedPhone)) {
        throw new Error('This invitation was sent to a different phone number');
      }
    }

    await tx.update(daoInvitations)
      .set({
        status: 'accepted',
        acceptedAt: new Date(),
        recipientUserId: userId,
        updatedAt: new Date(),
      })
      .where(and(
        eq(daoInvitations.id, invitation.id),
        eq(daoInvitations.status, 'pending'),
      ));

    const [existingMembership] = await tx.select({ id: daoMemberships.id })
      .from(daoMemberships)
      .where(and(
        eq(daoMemberships.daoId, invitation.daoId),
        eq(daoMemberships.userId, userId),
      ))
      .limit(1);

    let membership;
    if (existingMembership) {
      [membership] = await tx.update(daoMemberships)
        .set({
          role: invitation.role,
          status: 'approved',
          isBanned: false,
          joinedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(daoMemberships.id, existingMembership.id))
        .returning();
    } else {
      [membership] = await tx.insert(daoMemberships)
        .values({
          id: uuidv4(),
          userId,
          daoId: invitation.daoId,
          role: invitation.role,
          status: 'approved',
          joinedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning();
    }

    logger.info(`Invitation accepted: ${invitation.id}, User: ${userId}`);
    const inviterId = invitation.invitedBy;
    const acceptedDaoId = invitation.daoId;
    if (inviterId && inviterId !== userId) {
      setTimeout(() => {
        (async () => {
          try {
            const [{ db: storageDb }, { users }, { and, eq, isNull, sql }, { ActivityService, ActivityType }] = await Promise.all([
              import('../storage'),
              import('../../shared/schema'),
              import('drizzle-orm'),
              import('../services/activity-service'),
            ]);
            await storageDb
              .update(users)
              .set({ referredBy: inviterId })
              .where(and(eq(users.id, userId), isNull(users.referredBy)));
            try {
              await storageDb.execute(sql`
                INSERT INTO referrals ("id", "referrerId", "referredUserId", "isActive", "createdAt")
                VALUES (${crypto.randomUUID()}, ${inviterId}, ${userId}, true, NOW())
                ON CONFLICT ("referrerId", "referredUserId") DO UPDATE SET "isActive" = true
              `);
            } catch (refInsertErr) {
              logger.error(`Failed to insert referrals row on invitation acceptance: ${refInsertErr}`);
            }
            await ActivityService.awardPoints(
              inviterId,
              acceptedDaoId,
              ActivityType.INVITE,
              `Invited member ${userId} accepted DAO invitation`,
              undefined,
              { invitedUserId: userId, invitationId: invitation.id }
            );
          } catch (attrErr) {
            logger.warn(`Non-blocking invitation referral attribution failed: ${attrErr}`);
          }
        })();
      }, 0);
    }
    return membership;
  }).catch((err) => {
    logger.error(`Error accepting invitation: ${err}`);
    throw err;
  });
  if (!result) {
    const error = new Error('Invitation has expired');
    logger.error(`Error accepting invitation: ${error}`);
    throw error;
  }
  return result;
}

/**
 * Reject an invitation
 */
export async function rejectInvitation(
  inviteToken: string,
  rejectionReason?: string,
  userId?: string,
) {
  const expired = await db.transaction(async (tx) => {
    const [invitation] = await tx.select()
      .from(daoInvitations)
      .where(eq(daoInvitations.inviteLink, inviteToken))
      .for('update')
      .limit(1);

    if (!invitation) throw new Error('Invalid invitation');
    if (invitation.status === 'revoked') throw new Error('Invitation has been revoked');
    if (invitation.status === 'accepted') throw new Error('Invitation has already been used');
    if (invitation.status === 'rejected') throw new Error('Invitation has already been rejected');
    if (invitation.status !== 'pending') throw new Error(`Invitation already ${invitation.status}`);
    if (invitation.expiresAt && new Date() > new Date(invitation.expiresAt)) {
      await tx.update(daoInvitations).set({ status: 'expired', updatedAt: new Date() })
        .where(eq(daoInvitations.id, invitation.id));
      return true;
    }
    if (userId) {
      const [user] = await tx.select({
        id: users.id,
        email: users.email,
        phone: users.phone,
      }).from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw new Error('Authenticated account not found');
      if (invitation.recipientUserId && invitation.recipientUserId !== userId) {
        throw new Error('This invitation belongs to a different account');
      }
      if (invitation.invitedEmail &&
          (!user.email || user.email.trim().toLowerCase() !== invitation.invitedEmail.trim().toLowerCase())) {
        throw new Error('This invitation was sent to a different email address');
      }
      if (invitation.invitedPhone) {
        const normalize = (value: string) => value.replace(/\D/g, '').replace(/^0/, '254');
        if (!user.phone || normalize(user.phone) !== normalize(invitation.invitedPhone)) {
          throw new Error('This invitation was sent to a different phone number');
        }
      }
    }

    await tx.update(daoInvitations)
      .set({
        status: 'rejected',
        rejectedAt: new Date(),
        rejectionReason: typeof rejectionReason === 'string' ? rejectionReason.slice(0, 500) : undefined,
        updatedAt: new Date(),
      })
      .where(and(
        eq(daoInvitations.id, invitation.id),
        eq(daoInvitations.status, 'pending'),
      ));
    logger.info(`Invitation rejected: ${invitation.id}`);
    return false;
  }).catch((err) => {
    logger.error(`Error rejecting invitation: ${err}`);
    throw err;
  });
  if (expired) {
    const error = new Error('Invitation has expired');
    logger.error(`Error rejecting invitation: ${error}`);
    throw error;
  }
}

/**
 * Get pending invitations for a user
 */
export async function getPendingInvitations(userId: string) {
  try {
    const invitations = await db
      .select()
      .from(daoInvitations)
      .where(
        and(
          eq(daoInvitations.recipientUserId, userId),
          eq(daoInvitations.status, 'pending')
        )
      );

    return invitations;
  } catch (err) {
    logger.error(`Error getting pending invitations: ${err}`);
    throw err;
  }
}

/**
 * Get all invitations for a DAO
 */
export async function getDaoInvitations(daoId: string) {
  try {
    const invitations = await db
      .select()
      .from(daoInvitations)
      .where(eq(daoInvitations.daoId, daoId));

    return invitations;
  } catch (err) {
    logger.error(`Error getting DAO invitations: ${err}`);
    throw err;
  }
}

/**
 * Revoke an invitation
 */
export async function revokeInvitation(invitationId: string) {
  try {
    await db
      .update(daoInvitations)
      .set({
        status: 'revoked',
        updatedAt: new Date()
      })
      .where(eq(daoInvitations.id, invitationId));

    logger.info(`Invitation revoked: ${invitationId}`);
  } catch (err) {
    logger.error(`Error revoking invitation: ${err}`);
    throw err;
  }
}

/**
 * Generate a peer invite link for an existing member
 */
export async function generatePeerInviteLink(daoId: string, userId: string): Promise<string> {
  try {
    // Verify user is a member of the DAO
    const membership = await db
      .select()
      .from(daoMemberships)
      .where(
        and(
          eq(daoMemberships.userId, userId),
          eq(daoMemberships.daoId, daoId)
        )
      )
      .then(rows => rows[0]);

    if (!membership) {
      throw new Error('User is not a member of this DAO');
    }

    const peerInviteToken = generateInviteToken();
    const baseUrl = process.env.APP_BASE_URL || 'https://app.mtaa.com';
    const peerInviteLink = `${baseUrl}/invite/peer/${peerInviteToken}`;

    // Store for tracking
    const [invitation] = await db
      .insert(daoInvitations)
      .values({
        id: uuidv4(),
        daoId,
        invitedBy: userId,
        inviteLink: peerInviteToken,
        status: 'pending',
        isPeerInvite: true,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000), // 90 days
        createdAt: new Date(),
        updatedAt: new Date()
      })
      .returning();

    logger.info(`Peer invite link generated for DAO ${daoId}, by user ${userId}`);
    return peerInviteLink;
  } catch (err) {
    logger.error(`Error generating peer invite link: ${err}`);
    throw err;
  }
}

// ============================================
// API HANDLERS
// ============================================

/**
 * Handler: POST /api/dao/:daoId/invitations
 * Create invitation for new member
 */
export async function createInvitationHandler(req: Request, res: Response) {
  try {
    const { daoId } = req.params;
    const { invitedEmail, invitedPhone, role = 'member' } = req.body;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const invitation = await createInvitation(
      daoId,
      userId,
      invitedEmail,
      invitedPhone,
      undefined,
      role,
      false
    );

    // Send email if provided
    if (invitedEmail) {
      const inviterUser = await db
        .select()
        .from(users)
        .where(eq(users.id, userId))
        .then(rows => rows[0]);

      const daoRecord = await db
        .select({ name: daos.name })
        .from(daos)
        .where(eq(daos.id, daoId))
        .then(rows => rows[0]);

      const appBaseUrl = process.env.APP_BASE_URL || 'https://app.mtaa.com';
      await sendInvitationEmail(
        invitation.id,
        daoRecord?.name || 'Your DAO',
        inviterUser?.username || 'A community member',
        appBaseUrl
      );
    }

    res.json(invitation);
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(500).json({ error: 'Failed to create invitation' });
  }
}

/**
 * Handler: GET /api/invitations/pending
 * Get pending invitations for current user
 */
export async function inspectInvitationHandler(req: Request, res: Response) {
  try {
    const { inviteToken } = req.params;
    const [invitation] = await db
      .select({
        id: daoInvitations.id,
        daoId: daoInvitations.daoId,
        role: daoInvitations.role,
        status: daoInvitations.status,
        expiresAt: daoInvitations.expiresAt,
        invitedBy: daoInvitations.invitedBy,
      })
      .from(daoInvitations)
      .where(eq(daoInvitations.inviteLink, inviteToken))
      .limit(1);

    if (!invitation) return res.status(404).json({ error: 'Invalid invitation' });

    let status = invitation.status || 'pending';
    if (status === 'pending' && invitation.expiresAt && new Date() > new Date(invitation.expiresAt)) {
      status = 'expired';
    }

    const [dao] = await db
      .select({
        id: daos.id,
        name: daos.name,
        description: daos.description,
        daoType: daos.daoType,
        memberCount: daos.memberCount,
      })
      .from(daos)
      .where(eq(daos.id, invitation.daoId))
      .limit(1);

    if (!dao) return res.status(404).json({ error: 'Invitation community no longer exists' });

    let inviterName: string | undefined;
    if (invitation.invitedBy) {
      const [inviter] = await db.select({
        name: users.name,
        username: users.username,
      }).from(users).where(eq(users.id, invitation.invitedBy)).limit(1);
      inviterName = inviter?.name || inviter?.username || undefined;
    }

    return res.json({
      id: invitation.id,
      daoId: invitation.daoId,
      role: invitation.role,
      status,
      expiresAt: invitation.expiresAt,
      dao: {
        id: dao.id,
        name: dao.name,
        description: dao.description,
        daoType: dao.daoType,
        memberCount: dao.memberCount,
      },
      invitedBy: inviterName ? { name: inviterName } : undefined,
    });
  } catch (err) {
    logger.error(`Handler error inspecting invitation: ${err}`);
    return res.status(500).json({ error: 'Failed to inspect invitation' });
  }
}

export async function getPendingInvitationsHandler(req: Request, res: Response) {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const invitations = await getPendingInvitations(userId);
    res.json(invitations);
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(500).json({ error: 'Failed to get pending invitations' });
  }
}

/**
 * Handler: POST /api/invitations/:inviteToken/accept
 * Accept an invitation
 */
export async function acceptInvitationHandler(req: Request, res: Response) {
  try {
    const { inviteToken } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const membership = await acceptInvitation(inviteToken, userId);
    res.json({ status: 'accepted', membership });
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to accept invitation' });
  }
}

/**
 * Handler: POST /api/invitations/:inviteToken/reject
 * Reject an invitation
 */
export async function rejectInvitationHandler(req: Request, res: Response) {
  try {
    const { inviteToken } = req.params;
    const { reason } = req.body;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    await rejectInvitation(inviteToken, reason, userId);
    res.json({ status: 'rejected' });
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reject invitation' });
  }
}

/**
 * Handler: GET /api/dao/:daoId/peer-invite-link
 * Generate peer invite link for current user
 */
export async function getPeerInviteLinkHandler(req: Request, res: Response) {
  try {
    const { daoId } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const peerInviteLink = await generatePeerInviteLink(daoId, userId);
    res.json({ peerInviteLink });
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to generate peer invite link' });
  }
}

/**
 * Handler: GET /api/dao/:daoId/invitations
 * Get all invitations for a DAO
 */
export async function getDaoInvitationsHandler(req: Request, res: Response) {
  try {
    const { daoId } = req.params;
    const invitations = await getDaoInvitations(daoId);
    res.json(invitations);
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(500).json({ error: 'Failed to get DAO invitations' });
  }
}

/**
 * Handler: DELETE /api/dao/:daoId/invitations/:invitationId
 * Revoke an invitation
 */
export async function revokeInvitationHandler(req: Request, res: Response) {
  try {
    const { invitationId } = req.params;
    await revokeInvitation(invitationId);
    res.json({ status: 'revoked' });
  } catch (err) {
    logger.error(`Handler error: ${err}`);
    res.status(500).json({ error: 'Failed to revoke invitation' });
  }
}
