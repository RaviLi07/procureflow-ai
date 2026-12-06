import { SignJWT, jwtVerify, errors as joseErrors } from "jose";
import type { NextResponse } from "next/server";
import { ERROR_CODES, ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { AppError } from "@/server/http/response";

export const SESSION_COOKIE_NAME = "pf_session";
export const CSRF_COOKIE_NAME = "pf_csrf";
export const SESSION_TTL_SECONDS = 60 * 60 * 24;

const DEV_FALLBACK_SECRET = "procureflow-ai-dev-session-secret-change-in-production-32bytes";

export interface SessionJwtPayload {
  userId: string;
  email: string;
  tenantId: string;
  role: RoleKey;
  isSuperAdmin: boolean;
}

function getSessionSecretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.trim().length >= 16) {
    return new TextEncoder().encode(secret);
  }
  if (process.env.NODE_ENV === "production") {
    throw new AppError(
      ERROR_CODES.INTERNAL_ERROR,
      "SESSION_SECRET environment variable must be configured in production.",
      500
    );
  }
  return new TextEncoder().encode(DEV_FALLBACK_SECRET);
}

/**
 * Signs an HS256 JWT containing core session identity claims.
 */
export async function signSessionToken(
  payload: SessionJwtPayload,
  ttlSeconds: number = SESSION_TTL_SECONDS
): Promise<string> {
  return new SignJWT({
    userId: payload.userId,
    email: payload.email,
    tenantId: payload.tenantId,
    role: payload.role,
    isSuperAdmin: payload.isSuperAdmin,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(getSessionSecretKey());
}

/**
 * Verifies an HS256 JWT and validates expected session claims.
 */
export async function verifySessionToken(token: string): Promise<SessionJwtPayload> {
  try {
    const { payload } = await jwtVerify(token, getSessionSecretKey(), {
      algorithms: ["HS256"],
    });

    const userId = typeof payload.userId === "string" ? payload.userId : payload.sub;
    const email = payload.email;
    const tenantId = payload.tenantId;
    const role = payload.role;
    const isSuperAdmin = payload.isSuperAdmin;

    if (
      typeof userId !== "string" ||
      typeof email !== "string" ||
      typeof tenantId !== "string" ||
      typeof role !== "string" ||
      !ROLE_KEYS.includes(role as RoleKey) ||
      typeof isSuperAdmin !== "boolean"
    ) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, "Malformed session token.", 401);
    }

    return {
      userId,
      email,
      tenantId,
      role: role as RoleKey,
      isSuperAdmin,
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    if (err instanceof joseErrors.JWTExpired) {
      throw new AppError(ERROR_CODES.SESSION_EXPIRED, "Session has expired.", 401);
    }
    throw new AppError(ERROR_CODES.UNAUTHORIZED, "Invalid authentication token.", 401);
  }
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

/**
 * Extracts session JWT from Authorization Bearer header or pf_session cookie.
 */
export function extractTokenFromRequest(req: Request): {
  token: string | null;
  source: "bearer" | "cookie" | null;
} {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) {
      return { token: match[1].trim(), source: "bearer" };
    }
  }

  const cookies = parseCookies(req.headers.get("cookie"));
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken && cookieToken.length > 0) {
    return { token: cookieToken, source: "cookie" };
  }

  return { token: null, source: null };
}

function shouldUseSecureCookies(): boolean {
  if (process.env.NODE_ENV !== "production") return false;
  const appUrl = process.env.APP_URL?.trim().toLowerCase() ?? "";
  return appUrl.startsWith("https://");
}

/**
 * Sets HTTP-only session cookie on a NextResponse.
 */
export function setSessionCookie(
  res: NextResponse,
  token: string,
  maxAgeSeconds: number = SESSION_TTL_SECONDS
): NextResponse {
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: shouldUseSecureCookies(),
    maxAge: maxAgeSeconds,
  });
  return res;
}

/**
 * Clears the HTTP-only session cookie on a NextResponse.
 */
export function clearSessionCookie(res: NextResponse): NextResponse {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: shouldUseSecureCookies(),
    maxAge: 0,
  });
  return res;
}

function resolveExpectedOrigins(req: Request): Set<string> {
  const origins = new Set<string>();
  try {
    const reqUrl = new URL(req.url);
    origins.add(reqUrl.origin);

    const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
    if (host) {
      const proto =
        req.headers.get("x-forwarded-proto") || reqUrl.protocol.replace(":", "") || "http";
      origins.add(`${proto}://${host}`);
    }
  } catch {
    // Ignore malformed URLs; fall back to host header if available
  }
  return origins;
}

/**
 * Verifies CSRF protection for cookie-authenticated mutations.
 * Checks Origin/Referer mismatch and optional x-csrf-token vs pf_csrf cookie.
 */
export function verifyCsrf(req: Request): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return;
  }

  const { source } = extractTokenFromRequest(req);
  if (source !== "cookie") {
    return;
  }

  const expectedOrigins = resolveExpectedOrigins(req);
  const originHeader = req.headers.get("origin");
  if (originHeader !== null) {
    if (originHeader === "null") {
      throw new AppError(ERROR_CODES.FORBIDDEN, "CSRF check failed: invalid Origin.", 403);
    }
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      throw new AppError(ERROR_CODES.FORBIDDEN, "CSRF check failed: malformed Origin.", 403);
    }
    if (!expectedOrigins.has(parsedOrigin)) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "CSRF check failed: Origin mismatch.", 403);
    }
  } else {
    const refererHeader = req.headers.get("referer");
    if (refererHeader) {
      let parsedRefererOrigin: string;
      try {
        parsedRefererOrigin = new URL(refererHeader).origin;
      } catch {
        throw new AppError(ERROR_CODES.FORBIDDEN, "CSRF check failed: malformed Referer.", 403);
      }
      if (!expectedOrigins.has(parsedRefererOrigin)) {
        throw new AppError(ERROR_CODES.FORBIDDEN, "CSRF check failed: Referer mismatch.", 403);
      }
    }
  }

  const cookies = parseCookies(req.headers.get("cookie"));
  const csrfCookie = cookies[CSRF_COOKIE_NAME];
  const csrfHeader = req.headers.get("x-csrf-token");
  if (csrfCookie && (!csrfHeader || csrfHeader !== csrfCookie)) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "CSRF check failed: token mismatch.", 403);
  }
}
