import express, { type Request, type Response } from 'express';
import { isAuthenticated } from '../auth';
import { db } from '../db';
import { userFollows, users } from '../../shared/schema';
import { eq, and, ilike, or, ne } from 'drizzle-orm';
import { isFeatureEnabled } from '../utils/feature-flags';

const router = express.Router();

// Feature flag middleware
const requireFollowsFeature = (req: Request, res: Response, next: Function) => {
  if (!isFeatureEnabled('ENABLE_USER_FOLLOWS')) {
    return res.status(403).json({ error: 'Feature not available' });
  }
  next();
};

// Follow a user
router.post('/follow/:userId', requireFollowsFeature, isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const followerId = (req.user as any)?.id;

    if (!followerId) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    if (followerId === userId) {
      return res.status(400).json({ error: 'Cannot follow yourself' });
    }

    // Check if already following
    const existing = await db.query.userFollows.findFirst({
      where: and(
        eq(userFollows.followerId, followerId),
        eq(userFollows.followingId, userId)
      ),
    });

    if (existing) {
      return res.status(400).json({ error: 'Already following this user' });
    }

    await db.insert(userFollows).values({
      followerId,
      followingId: userId,
      followType: 'user',
    });

    res.json({ success: true, message: 'User followed successfully' });
  } catch (error) {
    console.error('Follow error:', error);
    res.status(500).json({ error: 'Failed to follow user' });
  }
});

// Unfollow a user
router.delete('/unfollow/:userId', requireFollowsFeature, isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const followerId = (req.user as any)?.id;

    if (!followerId) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    await db.delete(userFollows).where(
      and(
        eq(userFollows.followerId, followerId),
        eq(userFollows.followingId, userId)
      )
    );

    res.json({ success: true, message: 'User unfollowed successfully' });
  } catch (error) {
    console.error('Unfollow error:', error);
    res.status(500).json({ error: 'Failed to unfollow user' });
  }
});

// Get user's followers
router.get('/:userId/followers', async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;

    const followers = await db.query.userFollows.findMany({
      where: eq(userFollows.followingId, userId),
      with: {
        follower: {
          columns: {
            id: true,
            username: true,
            firstName: true,
            lastName: true,
            email: true,
            profileImageUrl: true,
          },
        },
      },
    });

    res.json(followers.map(f => f.follower));
  } catch (error) {
    console.error('Fetch followers error:', error);
    res.status(500).json({ error: 'Failed to fetch followers' });
  }
});

// Get user's following
router.get('/:userId/following', async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;

    const following = await db.query.userFollows.findMany({
      where: eq(userFollows.followerId, userId),
      with: {
        following: {
          columns: {
            id: true,
            username: true,
            firstName: true,
            lastName: true,
            email: true,
            profileImageUrl: true,
          },
        },
      },
    });

    res.json(following.map(f => f.following));
  } catch (error) {
    console.error('Fetch following error:', error);
    res.status(500).json({ error: 'Failed to fetch following' });
  }
});

// Discover members to follow
router.get('/discover/members', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const currentUserId = (req.user as any)?.id;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const pattern = q ? `%${q}%` : '%';

    const members = await db
      .select({
        id: users.id,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        profileImageUrl: users.profileImageUrl,
        roles: users.roles,
      })
      .from(users)
      .where(
        and(
          ne(users.id, currentUserId),
          or(
            ilike(users.username, pattern),
            ilike(users.firstName, pattern),
            ilike(users.lastName, pattern)
          )
        )
      )
      .limit(12);

    res.json({ success: true, members });
  } catch (error) {
    console.error('Discover members error:', error);
    res.status(500).json({ error: 'Failed to discover members' });
  }
});

// Check if following a user
router.get('/:userId/is-following/:targetUserId', requireFollowsFeature, isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { userId, targetUserId } = req.params;

    const isFollowing = await db.query.userFollows.findFirst({
      where: and(
        eq(userFollows.followerId, userId),
        eq(userFollows.followingId, targetUserId)
      ),
    });

    res.json({ isFollowing: !!isFollowing });
  } catch (error) {
    console.error('Check following error:', error);
    res.status(500).json({ error: 'Failed to check follow status' });
  }
});

export default router;


