interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

interface MemoryRateEntry {
  count: number;
  resetAtMs: number;
}

const memRevokedSessions = new Map<string, number>();
const memRevokedUsers = new Map<string, number>();
const memUsedReplayJtis = new Map<string, number>();
const memRateLimits = new Map<string, MemoryRateEntry>();
let memRevokeBefore = 0;

// Used strictly when process.env.ACCESS_PASSPHRASE_HASHES is empty in first-run setup
let claimedPassphraseHash: { id: string; hash: string } | null = null;
let claimedAdminHash: string | null = null;

function hasKvConfig(): boolean {
  return Boolean(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);
}

async function kvCommand<T = unknown>(command: Array<string | number>): Promise<T> {
  const url = process.env.KV_REST_API_URL!;
  const token = process.env.KV_REST_API_TOKEN!;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  if (!resp.ok) {
    throw new Error(`KV store error (${resp.status})`);
  }
  const data = (await resp.json()) as { result: T };
  return data.result;
}

export const sessionStore = {
  getMode(): 'kv' | 'memory' {
    return hasKvConfig() ? 'kv' : 'memory';
  },

  async checkRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    if (hasKvConfig()) {
      const redisKey = `vb:rl:${key}`;
      const count = await kvCommand<number>(['INCR', redisKey]);
      if (count === 1) {
        await kvCommand(['PEXPIRE', redisKey, windowMs]);
      }
      const ttl = await kvCommand<number>(['PTTL', redisKey]);
      return {
        allowed: count <= limit,
        remaining: Math.max(0, limit - count),
        resetAtMs: now + Math.max(ttl, 1000),
      };
    }

    const existing = memRateLimits.get(key);
    if (!existing || existing.resetAtMs <= now) {
      const entry = { count: 1, resetAtMs: now + windowMs };
      memRateLimits.set(key, entry);
      return { allowed: true, remaining: limit - 1, resetAtMs: entry.resetAtMs };
    }
    existing.count += 1;
    return {
      allowed: existing.count <= limit,
      remaining: Math.max(0, limit - existing.count),
      resetAtMs: existing.resetAtMs,
    };
  },

  async revokeSession(sessionId: string, ttlSeconds: number): Promise<void> {
    const expiresAt = Date.now() + ttlSeconds * 1000;
    if (hasKvConfig()) {
      await kvCommand(['SET', `vb:rev:sid:${sessionId}`, '1', 'EX', Math.max(60, ttlSeconds)]);
      return;
    }
    memRevokedSessions.set(sessionId, expiresAt);
  },

  async revokeUser(userId: string, revokedAtMs: number): Promise<void> {
    if (hasKvConfig()) {
      await kvCommand(['SET', `vb:rev:uid:${userId}`, String(revokedAtMs)]);
      return;
    }
    memRevokedUsers.set(userId, revokedAtMs);
  },

  async setRevokeBefore(timestampMs: number): Promise<void> {
    if (hasKvConfig()) {
      await kvCommand(['SET', 'vb:rev:epoch', String(timestampMs)]);
      return;
    }
    memRevokeBefore = Math.max(memRevokeBefore, timestampMs);
  },

  async isSessionRevoked(sessionId: string, userId: string, issuedAtMs: number): Promise<boolean> {
    const now = Date.now();
    if (hasKvConfig()) {
      const [sidRevoked, userRevokedAt, epochStr] = await Promise.all([
        kvCommand<string | null>(['GET', `vb:rev:sid:${sessionId}`]),
        kvCommand<string | null>(['GET', `vb:rev:uid:${userId}`]),
        kvCommand<string | null>(['GET', 'vb:rev:epoch']),
      ]);
      if (sidRevoked) return true;
      if (userRevokedAt && issuedAtMs <= Number(userRevokedAt)) return true;
      if (epochStr && issuedAtMs <= Number(epochStr)) return true;
      return false;
    }

    const sidExp = memRevokedSessions.get(sessionId);
    if (sidExp) {
      if (sidExp > now) return true;
      memRevokedSessions.delete(sessionId);
    }

    const userRevAt = memRevokedUsers.get(userId);
    if (userRevAt !== undefined && issuedAtMs <= userRevAt) {
      return true;
    }

    if (memRevokeBefore > 0 && issuedAtMs <= memRevokeBefore) {
      return true;
    }

    return false;
  },

  /**
   * Marks a one-time renewal token `jti` as consumed so old tokens cannot be replayed
   * after renewal. Returns false if `jti` was already used.
   */
  async consumeRenewalJti(jti: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    if (hasKvConfig()) {
      const res = await kvCommand<string | null>([
        'SET',
        `vb:jti:${jti}`,
        '1',
        'EX',
        Math.max(60, ttlSeconds),
        'NX',
      ]);
      return res === 'OK';
    }

    const existing = memUsedReplayJtis.get(jti);
    if (existing && existing > now) {
      return false;
    }
    memUsedReplayJtis.set(jti, now + ttlSeconds * 1000);
    return true;
  },

  async getClaimedCredentials(): Promise<{
    passphrase: { id: string; hash: string } | null;
    adminHash: string | null;
  }> {
    if (hasKvConfig()) {
      const [passJson, adminHash] = await Promise.all([
        kvCommand<string | null>(['GET', 'vb:setup:passphrase']),
        kvCommand<string | null>(['GET', 'vb:setup:admin']),
      ]);
      return {
        passphrase: passJson ? (JSON.parse(passJson) as { id: string; hash: string }) : null,
        adminHash: adminHash || null,
      };
    }
    return { passphrase: claimedPassphraseHash, adminHash: claimedAdminHash };
  },

  async claimInitialCredentials(
    passphrase: { id: string; hash: string },
    adminHash: string,
  ): Promise<boolean> {
    if (hasKvConfig()) {
      const res = await kvCommand<string | null>([
        'SET',
        'vb:setup:passphrase',
        JSON.stringify(passphrase),
        'NX',
      ]);
      if (res !== 'OK') return false;
      await kvCommand(['SET', 'vb:setup:admin', adminHash, 'NX']);
      return true;
    }
    if (claimedPassphraseHash !== null) return false;
    claimedPassphraseHash = passphrase;
    claimedAdminHash = adminHash;
    return true;
  },

  resetMemoryForTests(): void {
    memRevokedSessions.clear();
    memRevokedUsers.clear();
    memUsedReplayJtis.clear();
    memRateLimits.clear();
    memRevokeBefore = 0;
    claimedPassphraseHash = null;
    claimedAdminHash = null;
  },
};
