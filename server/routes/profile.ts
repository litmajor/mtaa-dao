import { Router } from "express";
import { db } from "../db";
import { users, vaults, contributions, userActivities, userIdentities } from "../../shared/schema";
import { eq, desc, and, sql } from "drizzle-orm";
import { authenticate } from "../auth";

const router = Router();

// GET /api/profile - Get user profile
router.get("/", authenticate, async (req, res) => {
  try {
    const userId = req.user!.id;

    // Get user data
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        password: false, // Exclude sensitive data
      },
    });

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const linkedIdentities = await db
      .select({ provider: userIdentities.provider })
      .from(userIdentities)
      .where(eq(userIdentities.userId, userId));

    const authProviders = [...new Set(linkedIdentities.map(identity => identity.provider))];
    const signInMethod = authProviders[0] ?? (user.email ? "email" : "unknown");

    // Get contribution stats
    const contributionStats = await db
      .select({
        totalContributions: sql<number>`COALESCE(SUM(CAST(${contributions.amount} AS DECIMAL)), 0)`,
        count: sql<number>`COUNT(*)`,
      })
      .from(contributions)
      .where(eq(contributions.userId, userId))
      .then(rows => rows[0] || { totalContributions: 0, count: 0 });

    // Get monthly contributions
    const monthlyContributions = await db
      .select({
        monthlyContributions: sql<number>`COALESCE(SUM(CAST(${contributions.amount} AS DECIMAL)), 0)`,
      })
      .from(contributions)
      .where(
        and(
          eq(contributions.userId, userId),
          sql`${contributions.createdAt} >= NOW() - INTERVAL '30 days'`
        )
      )
      .then(rows => rows[0]?.monthlyContributions || 0);

    // Calculate current streak
    const recentActivities = await db.query.userActivities.findMany({
      where: eq(userActivities.userId, userId),
      orderBy: [desc(userActivities.createdAt)],
      limit: 365,
    });

    let currentStreak = 0;
    if (recentActivities.length > 0) {
      let currentDate = new Date();
      currentDate.setHours(0, 0, 0, 0);
      for (const activity of recentActivities) {
        if (!activity.createdAt) continue;
        const activityDate = new Date(activity.createdAt);
        activityDate.setHours(0, 0, 0, 0);
        const diffDays = Math.floor((currentDate.getTime() - activityDate.getTime()) / (1000 * 60 * 60 * 24));
        if (diffDays === currentStreak) {
          currentStreak++;
        } else if (diffDays > currentStreak) {
          break;
        }
      }
    }

    // Get user's vaults
    const userVaults = await db.query.vaults.findMany({
      where: eq(vaults.userId, userId),
    });

    const totalBalance = userVaults.reduce((sum, vault) => 
      sum + parseFloat(vault.balance || "0"), 0
    );

    // Get recent contributions
    const recentContributions = await db.query.contributions.findMany({
      where: eq(contributions.userId, userId),
      orderBy: [desc(contributions.createdAt)],
      limit: 10,
    });

    res.json({
      user: {
        id: user.id,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        walletAddress: user.walletAddress,
        role: user.roles,
        roles: user.roles,
        joinedAt: user.createdAt,
        profilePicture: user.profileImageUrl,
        profileImageUrl: user.profileImageUrl,
        telegramUsername: user.telegramUsername,
        telegramLinked: Boolean(user.telegramChatId),
        authProviders,
        signInMethod,
      },
      recentActivities: recentActivities.slice(0, 15),
      contributionStats: {
        totalContributions: parseFloat(contributionStats.totalContributions.toString()),
        monthlyContributions: parseFloat(monthlyContributions.toString()),
        currentStreak,
        totalCount: contributionStats.count,
      },
      contributions: recentContributions,
      vaults: userVaults.map(v => ({
        id: v.id,
        balance: v.balance,
        name: v.name,
      })),
      totalBalance,
      votingTokenBalance: user.votingTokenBalance || 0,
    });
  } catch (error) {
    console.error("Error fetching profile:", error);
    res.status(500).json({ error: "Failed to fetch profile" });
  }
});

// PUT /api/profile - Update user profile (legacy)
router.put("/", authenticate, async (req, res) => {
  try {
    const userId = req.user!.id;
    const { firstName, lastName, profileImageUrl } = req.body;

    const updated = await db
      .update(users)
      .set({
        firstName,
        lastName,
        profileImageUrl,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated.length) {
      return res.status(404).json({ error: "User not found" });
    }
    const { password, ...userWithoutPassword } = updated[0];
    res.json(userWithoutPassword);
  } catch (error) {
    console.error("Error updating profile:", error);
    res.status(500).json({ error: "Failed to update profile" });
  }
});

// PUT /api/profile/update - Update user profile
router.put("/update", authenticate, async (req, res) => {
  try {
    const userId = req.user!.id;
    const { firstName, lastName, email, profileImageUrl } = req.body;

    const updated = await db
      .update(users)
      .set({
        firstName,
        lastName,
        email,
        profileImageUrl,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated.length) {
      return res.status(404).json({ error: "User not found" });
    }
    const { password, ...userWithoutPassword } = updated[0];
    res.json({ 
      success: true,
      message: "Profile updated successfully",
      user: userWithoutPassword 
    });
  } catch (error) {
    console.error("Error updating profile:", error);
    res.status(500).json({ 
      success: false,
      message: "Failed to update profile" 
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// NEW RESTful ENDPOINT (RECOMMENDED)
// ════════════════════════════════════════════════════════════════════════════════

// PUT /api/profile/username - Update user username
router.put("/username", authenticate, async (req, res) => {
  try {
    const userId = req.user!.id;
    const { newUsername } = req.body;

    if (!newUsername || typeof newUsername !== 'string' || newUsername.trim() === '') {
      return res.status(400).json({ error: "Username cannot be empty" });
    }

    // Check if username is already taken
    const existingUser = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, newUsername.trim()));

    if (existingUser.length > 0 && existingUser[0].id !== userId) {
      return res.status(409).json({ error: "Username is already taken" });
    }

    const updated = await db
      .update(users)
      .set({
        username: newUsername.trim(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated.length) {
      return res.status(404).json({ error: "User not found" });
    }

    const { password, ...userWithoutPassword } = updated[0];
    res.json({ 
      success: true,
      message: "Username updated successfully",
      user: userWithoutPassword 
    });
  } catch (error) {
    console.error("Error updating username:", error);
    res.status(500).json({ 
      success: false,
      error: "Failed to update username" 
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// DEPRECATED ENDPOINT (Keep for 6 months, then remove)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * @deprecated Use PUT /api/profile/username instead
 * Sunset: 2026-09-01
 */
// POST /api/profile/update-username - Update user username (legacy)
router.post("/update-username", authenticate, async (req, res) => {
  // Issue deprecation warning
  res.setHeader('Deprecation', 'true');
  res.setHeader('Sunset', 'Wed, 01 Sep 2026 00:00:00 GMT');
  res.setHeader('Link', '</api/profile/username>; rel="successor-version"');
  res.setHeader('Warning', '299 - "POST /api/profile/update-username is deprecated. Use PUT /api/profile/username instead"');

  try {
    const userId = req.user!.id;
    const { newUsername } = req.body;

    if (!newUsername || typeof newUsername !== 'string' || newUsername.trim() === '') {
      return res.status(400).json({ error: "Username cannot be empty" });
    }

    // Check if username is already taken
    const existingUser = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, newUsername.trim()));

    if (existingUser.length > 0 && existingUser[0].id !== userId) {
      return res.status(409).json({ error: "Username is already taken" });
    }

    const updated = await db
      .update(users)
      .set({
        username: newUsername.trim(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated.length) {
      return res.status(404).json({ error: "User not found" });
    }

    const { password, ...userWithoutPassword } = updated[0];
    res.json({ 
      success: true,
      message: "Username updated successfully",
      user: userWithoutPassword 
    });
  } catch (error) {
    console.error("Error updating username:", error);
    res.status(500).json({ 
      success: false,
      error: "Failed to update username" 
    });
  }
});

// GET user contributions
router.get('/contributions', async (req, res) => {
  try {
    const userId = (req as any).userId;

    const userContributions = await db
      .select({
        id: sql`CAST(${contributions.id} AS TEXT)`,
        daoId: contributions.daoId,
        amount: contributions.amount,
        purpose: contributions.purpose,
        createdAt: contributions.createdAt,
      })
      .from(contributions)
      .where(eq(contributions.userId, userId))
      .orderBy(desc(contributions.createdAt))
      .limit(50);

    const mappedContributions = userContributions.map((entry) => ({
      ...entry,
      contributionType: entry.purpose,
    }));

    res.json({ 
      success: true,
      contributions: mappedContributions
    });
  } catch (error) {
    console.error('Error fetching contributions:', error);
    res.status(500).json({ error: 'Failed to fetch contributions' });
  }
});

export default router;