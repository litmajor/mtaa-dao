import { describe, expect, it } from 'vitest';
import {
  createSettingsCredentialEncryption,
  MissingCredentialEncryptionConfigError,
} from './settingsCredentialEncryption';

describe('settings credential encryption', () => {
  it('refuses to encrypt or decrypt when key material is missing', () => {
    const encryption = createSettingsCredentialEncryption('', '');

    expect(() => encryption.encrypt('credential')).toThrow(MissingCredentialEncryptionConfigError);
    expect(() => encryption.decrypt('iv.tag.ciphertext')).toThrow(MissingCredentialEncryptionConfigError);
  });

  it('preserves the existing authenticated encryption format when configured', () => {
    const encryption = createSettingsCredentialEncryption('a'.repeat(32), 'b'.repeat(16));
    const encrypted = encryption.encrypt('credential');

    expect(encrypted.split('.')).toHaveLength(3);
    expect(encryption.decrypt(encrypted)).toBe('credential');
  });
});
