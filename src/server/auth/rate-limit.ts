import { ERROR_CODES } from "@/lib/contracts/enums";
import { AppError } from "@/server/http/response";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

const globalForRateLimit = globalThis as unknown as {
  __procureflowRateLimitStore?: Map<string, number[]>;
};

function getStore(): Map<string, number[]> {
  if (!globalForRateLimit.__procureflowRateLimitStore) {
    globalForRateLimit.__procureflowRateLimitStore = new Map<string, number[]>();
  }
  return globalForRateLimit.__procureflowRateLimitStore;
}

/**
 * In-memory sliding window rate limiter.
 * Tracks timestamps per key within [now - windowMs, now].
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const store = getStore();
  const now = Date.now();
  const windowStart = now - windowMs;

  if (store.size > 10_000) {
    for (const [k, timestamps] of store.entries()) {
      const fresh = timestamps.filter((ts) => ts > windowStart);
      if (fresh.length === 0) {
        store.delete(k);
      } else {
        store.set(k, fresh);
      }
    }
  }

  const existing = store.get(key) ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= limit) {
    const oldest = active[0] ?? now;
    const resetAt = oldest + windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    store.set(key, active);
    return {
      allowed: false,
      remaining: 0,
      resetAt,
      retryAfterSeconds,
    };
  }

  active.push(now);
  store.set(key, active);

  const oldest = active[0] ?? now;
  const resetAt = oldest + windowMs;

  return {
    allowed: true,
    remaining: Math.max(0, limit - active.length),
    resetAt,
    retryAfterSeconds: 0,
  };
}

/**
 * Enforces a sliding window rate limit and throws AppError(RATE_LIMITED, 429) if exceeded.
 */
export function assertRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const result = checkRateLimit(key, limit, windowMs);
  if (!result.allowed) {
    throw new AppError(
      ERROR_CODES.RATE_LIMITED,
      "Too many requests. Please try again later.",
      429,
      {
        retryAfterSeconds: result.retryAfterSeconds,
        resetAt: new Date(result.resetAt).toISOString(),
      }
    );
  }
  return result;
}

/**
 * Extracts best-effort client IP address from request headers.
 */
export function getClientIp(req: Request): string {
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}

/**
 * Clears all rate limit buckets (intended for automated tests).
 */
export function resetRateLimits(): void {
  getStore().clear();
}
