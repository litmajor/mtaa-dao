import scryptPkg from 'scrypt-js';
import { bytesToHex, hexToBytes, keccak256 } from 'viem';

const { scrypt } = scryptPkg;

export interface EthereumKeystoreV3 {
  version: 3;
  id: string;
  address: string;
  crypto: {
    cipher: 'aes-128-ctr';
    ciphertext: string;
    cipherparams: {
      iv: string;
    };
    kdf: 'scrypt' | 'pbkdf2';
    kdfparams:
      | {
          dklen: number;
          n: number;
          r: number;
          p: number;
          salt: string;
        }
      | {
          c: number;
          dklen: number;
          prf: 'hmac-sha256';
          salt: string;
        };
    mac: string;
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(bytes).slice(2);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function deriveKey(
  passphrase: string,
  kdf: 'scrypt' | 'pbkdf2',
  kdfparams: Record<string, any>
): Promise<Uint8Array> {
  const passwordBytes = new TextEncoder().encode(passphrase);
  const salt = hexToBytes(`0x${String(kdfparams.salt).replace(/^0x/, '')}`);
  const dklen = Number(kdfparams.dklen ?? 32);

  if (kdf === 'scrypt') {
    return scrypt(
      passwordBytes,
      salt,
      Number(kdfparams.n),
      Number(kdfparams.r),
      Number(kdfparams.p),
      dklen
    );
  }

  if (kdf === 'pbkdf2') {
    if (kdfparams.prf && kdfparams.prf !== 'hmac-sha256') {
      throw new Error(`Unsupported pbkdf2 PRF: ${kdfparams.prf}`);
    }
    const baseKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(passwordBytes),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: toArrayBuffer(salt),
        iterations: Number(kdfparams.c),
        hash: 'SHA-256',
      },
      baseKey,
      dklen * 8
    );
    return new Uint8Array(bits);
  }

  throw new Error(`Unsupported keystore KDF: ${kdf}`);
}

/**
 * Encrypt a 32-byte private key into standard Ethereum Web3 Secret Storage v3 JSON
 * (scrypt + aes-128-ctr + keccak256 MAC) without importing ethers.
 */
export async function encryptKeystoreV3(
  privateKey: Uint8Array | `0x${string}`,
  address: string,
  passphrase: string,
  options: { n?: number; r?: number; p?: number } = {}
): Promise<EthereumKeystoreV3> {
  const pkBytes = typeof privateKey === 'string' ? hexToBytes(privateKey) : privateKey;
  if (pkBytes.length !== 32) {
    throw new Error('Private key must be 32 bytes');
  }

  const n = options.n ?? 131072;
  const r = options.r ?? 8;
  const p = options.p ?? 1;
  const dklen = 32;

  const salt = new Uint8Array(32);
  const iv = new Uint8Array(16);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const passwordBytes = new TextEncoder().encode(passphrase);
  const derivedKey = await scrypt(passwordBytes, salt, n, r, p, dklen);

  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(derivedKey.slice(0, 16)),
    { name: 'AES-CTR' },
    false,
    ['encrypt']
  );

  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-CTR', counter: toArrayBuffer(iv), length: 128 },
    aesKey,
    toArrayBuffer(pkBytes)
  );
  const ciphertextBytes = new Uint8Array(encryptedBuffer);

  const macHex = keccak256(concatBytes(derivedKey.slice(16, 32), ciphertextBytes)).slice(2);

  return {
    version: 3,
    id: generateUuidV4(),
    address: address.replace(/^0x/, '').toLowerCase(),
    crypto: {
      cipher: 'aes-128-ctr',
      ciphertext: bytesToHex(ciphertextBytes).slice(2),
      cipherparams: {
        iv: bytesToHex(iv).slice(2),
      },
      kdf: 'scrypt',
      kdfparams: {
        dklen,
        n,
        r,
        p,
        salt: bytesToHex(salt).slice(2),
      },
      mac: macHex,
    },
  };
}

/**
 * Decrypt a standard Ethereum Web3 Secret Storage v3 JSON keystore and verify its MAC.
 */
export async function decryptKeystoreV3(
  jsonOrObject: string | Record<string, any>,
  passphrase: string
): Promise<{ privateKey: `0x${string}`; address?: string }> {
  const data = typeof jsonOrObject === 'string' ? JSON.parse(jsonOrObject) : jsonOrObject;
  const cryptoSection = data?.crypto ?? data?.Crypto;
  if (!data || data.version !== 3 || !cryptoSection) {
    throw new Error('Invalid Ethereum V3 keystore');
  }
  if (cryptoSection.cipher !== 'aes-128-ctr') {
    throw new Error(`Unsupported keystore cipher: ${cryptoSection.cipher}`);
  }

  const derivedKey = await deriveKey(passphrase, cryptoSection.kdf, cryptoSection.kdfparams);
  const ciphertextBytes = hexToBytes(`0x${String(cryptoSection.ciphertext).replace(/^0x/, '')}`);
  const computedMac = keccak256(concatBytes(derivedKey.slice(16, 32), ciphertextBytes)).slice(2);
  const expectedMac = String(cryptoSection.mac).replace(/^0x/, '').toLowerCase();

  if (computedMac.toLowerCase() !== expectedMac) {
    throw new Error('Invalid password');
  }

  const ivBytes = hexToBytes(`0x${String(cryptoSection.cipherparams.iv).replace(/^0x/, '')}`);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(derivedKey.slice(0, 16)),
    { name: 'AES-CTR' },
    false,
    ['decrypt']
  );

  const decryptedBuffer = await crypto.subtle.decrypt(
    { name: 'AES-CTR', counter: toArrayBuffer(ivBytes), length: 128 },
    aesKey,
    toArrayBuffer(ciphertextBytes)
  );
  const privateKey = bytesToHex(new Uint8Array(decryptedBuffer)) as `0x${string}`;

  return {
    privateKey,
    address: typeof data.address === 'string' ? `0x${data.address.replace(/^0x/, '')}` : undefined,
  };
}
