import Redis from "ioredis";
import { ApiError } from "../utils/ApiError.js";

const memoryWindows = new Map();
let rateLimitRedis = null;

function getRateLimitRedis() {
  if (!process.env.REDIS_URL) return null;
  if (!rateLimitRedis) {
    rateLimitRedis = new Redis(process.env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    rateLimitRedis.on("error", () => undefined);
  }
  return rateLimitRedis;
}

export async function closeRateLimitRedis() {
  if (rateLimitRedis) {
    await rateLimitRedis.quit().catch(() => undefined);
    rateLimitRedis = null;
  }
}

export function createRateLimiter({
  windowMs = 60_000,
  maxRequests = 60,
} = {}) {
  return async function rateLimiter(req, res, next) {
    const key = `rl:${req.tenantId || req.ip}:${req.baseUrl}`;
    const redis = getRateLimitRedis();

    if (redis && redis.status === "ready") {
      try {
        const count = await redis.incr(key);
        if (count === 1) {
          await redis.pexpire(key, windowMs);
        }
        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader(
          "X-RateLimit-Remaining",
          String(Math.max(0, maxRequests - count))
        );
        if (count > maxRequests) {
          return next(new ApiError(429, "Rate limit exceeded. Please retry later."));
        }
        return next();
      } catch {
        // Fall back to in-memory window if Redis is unavailable
      }
    }

    const now = Date.now();
    const entry = memoryWindows.get(key);
    if (!entry || entry.resetAt <= now) {
      memoryWindows.set(key, { count: 1, resetAt: now + windowMs });
      res.setHeader("X-RateLimit-Limit", String(maxRequests));
      res.setHeader("X-RateLimit-Remaining", String(maxRequests - 1));
      return next();
    }

    entry.count += 1;
    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader(
      "X-RateLimit-Remaining",
      String(Math.max(0, maxRequests - entry.count))
    );
    if (entry.count > maxRequests) {
      return next(new ApiError(429, "Rate limit exceeded. Please retry later."));
    }
    return next();
  };
}

export const rateLimitMiddleware = createRateLimiter();
