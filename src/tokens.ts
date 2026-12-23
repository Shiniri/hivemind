// Agent tokens: "hm_" + 32 random bytes (base64url). Only the SHA-256 hash is stored;
// for random tokens of this length a slow hash adds nothing.
export function generateToken(): string {
  return `hm_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}
