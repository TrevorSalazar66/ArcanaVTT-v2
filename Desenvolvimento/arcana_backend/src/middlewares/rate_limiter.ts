import type { Context, Next } from 'hono';
import type { Env, HonoVariables } from '../types/env';

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/**
 * Limita taxa de requisições por escopo + IP contra flood e força bruta,
 * sem confiar em cabeçalhos controláveis pelo cliente como fingerprint.
 */
export function createRateLimiter(
  maxRequests = 90,
  windowMs = 60_000,
  scope = 'global',
) {
  return async (
    c: Context<{ Bindings: Env; Variables: HonoVariables }>,
    next: Next,
  ): Promise<Response | void> => {
    const ip =
      c.req.header('CF-Connecting-IP') ??
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
      'local';
    const key = `${scope}:${ip}`;
    const now = Date.now();

    // Remove entradas expiradas periodicamente para evitar crescimento ilimitado em memória
    if (buckets.size > 500) {
      for (const [bucketKey, bucket] of buckets.entries()) {
        if (bucket.resetAt <= now) {
          buckets.delete(bucketKey);
        }
      }
    }

    const current = buckets.get(key);
    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      await next();
      return;
    }

    if (current.count >= maxRequests) {
      return c.json(
        {
          ok: false,
          error: 'RATE_LIMITED',
          message: 'Muitas requisicoes em curto periodo. Aguarde alguns segundos.',
        },
        429,
      );
    }

    current.count += 1;
    await next();
  };
}

export function resetRateLimiterForTests(): void {
  buckets.clear();
}

