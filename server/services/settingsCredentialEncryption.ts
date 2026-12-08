import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'crypto';

const ENCRYPTION_ALGORITHM = 'aes-256-gcm';

export class MissingCredentialEncryptionConfigError extends Error {
  readonly code = 'ENCRYPTION_NOT_CONFIGURED';
  readonly statusCode = 503;

  constructor() {
    super('Exchange API key encryption is not configured');
    this.name = 'MissingCredentialEncryptionConfigError';
  }
}

export function createSettingsCredentialEncryption(masterKey: string, salt: string) {
  const derivedKey = masterKey && salt
    ? pbkdf2Sync(masterKey, salt, 100000, 32, 'sha256')
    : null;

  const requireKey = (): Buffer => {
    if (!derivedKey) throw new MissingCredentialEncryptionConfigError();
    return derivedKey;
  };

  return {
    encrypt(data: string): string {
      const key = requireKey();
      const iv = randomBytes(12);
      const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);

      let encrypted = cipher.update(data, 'utf8', 'hex');
      encrypted += cipher.final('hex');

      return `${iv.toString('hex')}.${cipher.getAuthTag().toString('hex')}.${encrypted}`;
    },

    decrypt(encryptedData: string): string {
      const key = requireKey();
      const parts = encryptedData.split('.');
      if (parts.length !== 3) {
        throw new Error('Invalid encrypted data format');
      }

      const iv = Buffer.from(parts[0] ?? '', 'hex');
      const authTag = Buffer.from(parts[1] ?? '', 'hex');
      const encrypted = parts[2] ?? '';
      const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
      decipher.setAuthTag(authTag);

      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    },
  };
}
