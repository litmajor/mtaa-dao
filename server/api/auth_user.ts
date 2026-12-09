 import type { Request, Response } from 'express';
import { db } from '../storage';
import { users } from '../../shared/schema';
import { eq } from 'drizzle-orm';

export async function authUserHandler(req: Request, res: Response) {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { message: 'Not authenticated' }
      });
    }

    const claimSub = (req.user?.claims && (req.user.claims as any).sub) ? String((req.user.claims as any).sub) : undefined;
    const userIdToQuery = req.user?.id || claimSub;

    if (!userIdToQuery) {
      return res.status(401).json({ success: false, error: { message: 'Not authenticated' } });
    }

    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        phone: users.phone,
        firstName: users.firstName,
        lastName: users.lastName,
        roles: users.roles,
        walletAddress: users.walletAddress,
        isEmailVerified: users.isEmailVerified,
        isPhoneVerified: users.isPhoneVerified,
        profileImageUrl: users.profileImageUrl,
      })
      .from(users)
      .where(eq(users.id, userIdToQuery))
      .limit(1);

    if (!user) {
      return res.status(404).json({
        success: false,
        error: { message: 'User not found' }
      });
    }

    res.json({
      success: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
          phone: user.phone,
          firstName: user.firstName,
          lastName: user.lastName,
          role: typeof user.roles === 'string' ? user.roles : 'user',
          walletAddress: user.walletAddress,
          isEmailVerified: user.isEmailVerified,
          isPhoneVerified: user.isPhoneVerified,
          profilePicture: user.profileImageUrl,
        },
      },
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to get user' }
    });
  }
}