import { otpService } from './services/otpService';

export async function generateAndSendOTP({ email, phone }: { email?: string; phone?: string }) {
  const identifier = email || phone;
  if (!identifier) throw new Error('Email or phone is required');

  const otp = await otpService.storeOTP(identifier, '');
  if (email) {
    await otpService.sendEmailOTP(email, otp);
  } else if (phone) {
    await otpService.sendSMSOTP(phone, otp);
  }
}

export async function verifyOTP({ email, phone, otp }: { email?: string; phone?: string; otp: string }) {
  const identifier = email || phone;
  if (!identifier) return false;

  const verification = await otpService.verifyOTP(identifier, otp);
  return verification.valid;
}
