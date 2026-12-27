import type { Response } from 'express';
import { config } from '../config';
import { randomBytes, safeEqual } from './crypto';

/**
 * Double-submit CSRF protection.
 *
 * Signing in sets a `csrf` cookie that scripts of this page can read. Every
 * request that changes something has to repeat it in the `X-CSRF-Token`
 * header. A page elsewhere can neither read that cookie nor send that header,
 * and `SameSite=Lax` keeps most such requests from having cookies at all.
 * There is no switch for this: nothing works better without it.
 */

export const CSRF_COOKIE = 'csrf';
export const CSRF_HEADER = 'x-csrf-token';

export function setCsrfCookie(res: Response, maxAgeMs: number): string {
  const token = randomBytes(16);
  res.cookie(CSRF_COOKIE, token, { httpOnly: false, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: maxAgeMs });
  return token;
}

export function validateCsrf(cookieToken: string | undefined, headerToken: string | undefined): boolean {
  if (!cookieToken || !headerToken) return false;
  return cookieToken.length === 32 && safeEqual(cookieToken, headerToken);
}
