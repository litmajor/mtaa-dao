import type { Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../storage';
import { users } from '../../shared/schema';
import { eq, sql } from 'drizzle-orm';
import { generateTokens, hashPassword } from '../auth';
import { otpService } from '../services/otpService';
import { setAuthSessionCookies } from '../utils/authSessionCookies';
import { normalizePhoneNumber } from '../../shared/phoneUtils';

/**
 * Helper to insert a new user with an automatically generated, unique slug.
 * Handles Postgres 23505 unique constraint violations on `users_slug_unique_idx`.
 */
async function createUserWithUniqueSlug(userValues: Omit<typeof users.$inferInsert, 'slug'>) {
  const baseIdentifier = userValues.email 
    ? userValues.email.split('@')[0] 
    : userValues.phone 
      ? userValues.phone.replace(/[^0-9]/g, '') 
      : 'user';

  const baseSlug = baseIdentifier.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'user';

  let currentSlug = baseSlug;
  const maxAttempts = 5;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const [newUser] = await db
        .insert(users)
        .values({
          ...userValues,
          slug: currentSlug,
        })
        .returning();

      return newUser;
    } catch (error: any) {
      // Catch Postgres unique violation (23505) specifically for slug or general unique collisions
      const isUniqueViolation = error?.code === '23505' || error?.message?.includes('users_slug');
      
      if (isUniqueViolation && attempt < maxAttempts - 1) {
        const randomSuffix = crypto.randomBytes(2).toString('hex'); // 4-character hex suffix
        currentSlug = `${baseSlug}-${randomSuffix}`;
        continue;
      }
      throw error;
    }
  }

  throw new Error('Failed to generate a unique user slug after multiple attempts');
}

export async function authRegisterHandler(req: Request, res: Response) {
  try {
    const { password, preferredOtpChannel } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phone = typeof req.body.phone === 'string' ? normalizePhoneNumber(req.body.phone) : '';

    // Validate input - need either email or phone
    if ((!email && !phone) || !password) {
      return res.status(400).json({
        success: false,
        error: 'Email or phone, and password are required'
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        error: 'Password must be at least 8 characters'
      });
    }

    // Check if user already exists
    const existingUser = await db
      .select({ id: users.id })
      .from(users)
      .where(
        email 
          ? eq(users.email, email)
          : eq(users.phone, phone!)
      )
      .limit(1);

    if (existingUser.length > 0) {
      return res.status(400).json({
        success: false,
        error: email 
          ? 'User with this email already exists'
          : 'User with this phone number already exists'
      });
    }

    // Generate and store OTP in Redis
    const identifier = email || phone;
    const passwordHash = await hashPassword(password);
    const otp = await otpService.storeOTP(identifier, passwordHash);

    // Send OTP via preferred channel when available, falling back to email/SMS
    try {
      const channel = preferredOtpChannel === 'whatsapp' && phone
        ? 'whatsapp'
        : preferredOtpChannel === 'sms' && phone
          ? 'sms'
          : email
            ? 'email'
            : 'sms';

      if (email) {
        await otpService.sendOTPByChannel(email, otp, 'email');
      } else if (phone) {
        await otpService.sendOTPByChannel(phone, otp, channel as 'sms' | 'whatsapp');
      }
    } catch (sendError) {
      // Clean up OTP if sending fails
      await otpService.deleteOTP(identifier);
      console.error('Registration OTP delivery failed', {
        name: sendError instanceof Error ? sendError.name : 'UnknownError',
        code: typeof (sendError as any)?.code === 'string' ? (sendError as any).code : undefined,
      });
      return res.status(503).json({
        success: false,
        error: 'Verification code delivery is temporarily unavailable. Please try again later.',
      });
    }

    res.status(200).json({
      success: true,
      message: `Verification code sent to your ${email ? 'email' : 'phone'}`,
      ...(process.env.NODE_ENV !== 'production' && process.env.ALLOW_TEST_OTP === 'true'
        ? { developmentOtp: '000000' }
        : {}),
    });
  } catch (error) {
    const errorCode = (error as any)?.code || (error as any)?.cause?.code;
    console.error('Registration failed', {
      name: error instanceof Error ? error.name : 'UnknownError',
      ...(typeof errorCode === 'string' ? { code: errorCode } : {}),
    });
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.startsWith('[UnifiedRedis] Redis unavailable for security-sensitive key otp:')) {
      return res.status(503).json({
        success: false,
        error: 'Registration is temporarily unavailable. Please try again later.',
      });
    }
    res.status(500).json({
      success: false,
      error: 'Registration failed'
    });
  }
}

// Verify OTP handler
export async function verifyOtpHandler(req: Request, res: Response) {
  try {
    const { otp } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phone = typeof req.body.phone === 'string' ? normalizePhoneNumber(req.body.phone) : '';
    const rawReferralCode = typeof req.body.referralCode === 'string' ? req.body.referralCode.trim() : '';
    const identifier = email || phone;

    if (!identifier || !otp) {
      return res.status(400).json({
        success: false,
        error: 'Email/phone and OTP are required'
      });
    }

    // Verify OTP
    const verification = await otpService.verifyOTP(identifier, otp);
    
    if (!verification.valid) {
      return res.status(400).json({
        success: false,
        error: verification.error || 'Invalid OTP'
      });
    }

    // OTP verified, create user with unique slug collision handling
    if (!verification.password) {
      return res.status(400).json({ success: false, error: 'Registration expired. Please start again.' });
    }

    const newUserId = crypto.randomUUID();
    let resolvedReferrerId: string | null = null;
    if (rawReferralCode) {
      try {
        const [directReferrer] = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.referralCode, rawReferralCode))
          .limit(1);

        if (directReferrer && directReferrer.id !== newUserId) {
          resolvedReferrerId = directReferrer.id;
        } else if (/^MTAA-[A-Za-z0-9]{6,}$/i.test(rawReferralCode)) {
          const prefix = rawReferralCode.slice(5, 11).toUpperCase();
          const [prefixReferrer] = await db
            .select({ id: users.id })
            .from(users)
            .where(sql`UPPER(LEFT(${users.id}, 6)) = ${prefix}`)
            .limit(1);
          if (prefixReferrer && prefixReferrer.id !== newUserId) {
            resolvedReferrerId = prefixReferrer.id;
          }
        }
      } catch (refLookupErr) {
        console.warn('Referral lookup skipped:', refLookupErr);
      }
    }

    const newUser = await createUserWithUniqueSlug({
      id: newUserId,
      email: email || null,
      phone: phone || null,
      password: verification.password,
      firstName: '',
      lastName: '',
      roles: 'user',
      referredBy: resolvedReferrerId,
      isEmailVerified: !!email,
      isPhoneVerified: !!phone,
      isBanned: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    if (resolvedReferrerId) {
      try {
        await db.execute(sql`
          INSERT INTO referrals ("id", "referrerId", "referredUserId", "isActive", "createdAt")
          VALUES (${crypto.randomUUID()}, ${resolvedReferrerId}, ${newUser.id}, false, NOW())
          ON CONFLICT ("referrerId", "referredUserId") DO NOTHING
        `);
      } catch (refInsertErr) {
        console.error('Failed to insert referrals row during registration:', refInsertErr);
      }
    }

    // Clean up OTP from Redis
    await otpService.deleteOTP(identifier);

    // Generate tokens
    const tokens = generateTokens({
      sub: newUser.id,
      email: newUser.email || newUser.phone || '',
      role: typeof newUser.roles === 'string' ? newUser.roles : 'user',
    });

    // Match login's cookie-only session contract so the authenticated app can
    // use the newly verified session without exposing tokens to JavaScript.
    const csrfToken = setAuthSessionCookies(res, tokens);

    res.status(201).json({
      success: true,
      data: {
        csrfToken,
        user: {
          id: newUser.id,
          slug: newUser.slug,
          email: newUser.email,
          phone: newUser.phone,
          firstName: newUser.firstName,
          lastName: newUser.lastName,
          role: typeof newUser.roles === 'string' ? newUser.roles : 'user',
          walletAddress: newUser.walletAddress,
          isEmailVerified: newUser.isEmailVerified,
          isPhoneVerified: newUser.isPhoneVerified,
          profilePicture: newUser.profileImageUrl,
        },
      },
    });
  } catch (error) {
    console.error('OTP verification error:', error);
    res.status(500).json({
      success: false,
      error: 'OTP verification failed'
    });
  }
}

// Resend OTP handler
export async function resendOtpHandler(req: Request, res: Response) {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phone = typeof req.body.phone === 'string' ? normalizePhoneNumber(req.body.phone) : '';
    const identifier = email || phone;

    if (!identifier) {
      return res.status(400).json({
        success: false,
        error: 'Email or phone is required'
      });
    }

    // Verify OTP data exists (to get the password)
    const pendingPassword = await otpService.getPendingPassword(identifier);
    if (!pendingPassword) {
      return res.status(400).json({
        success: false,
        error: 'No active registration found. Please start registration again.'
      });
    }

    // Generate new OTP and store in Redis
    const otp = await otpService.storeOTP(identifier, pendingPassword);

    // Send new OTP
    try {
      if (email) {
        await otpService.sendEmailOTP(email, otp);
      } else if (phone) {
        await otpService.sendSMSOTP(phone, otp);
      }
    } catch (sendError) {
      throw new Error('Failed to send verification code. Please try again.');
    }

    // Log for development
    if (process.env.NODE_ENV === 'development') {
      console.log(`🔐 New OTP for ${identifier}: ${otp}`);
    }

    res.status(200).json({
      success: true,
      message: `New verification code sent to your ${email ? 'email' : 'phone'}`
    });
  } catch (error) {
    console.error('Resend OTP error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to resend OTP'
    });
  }
}