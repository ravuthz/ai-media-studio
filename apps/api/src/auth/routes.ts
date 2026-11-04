import { Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../deps";
import { ApiError, body } from "../http";
import {
  changePassword,
  createSession,
  deleteSession,
  RateLimiter,
  register,
  userForToken,
  verifyCredentials,
} from "./service";

export const SESSION_COOKIE = "ams_session";

const Credentials = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(200),
  name: z.string().max(100).optional(),
});

function tokenFrom(c: Parameters<MiddlewareHandler<AppEnv>>[0]): string | undefined {
  const header = c.req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return getCookie(c, SESSION_COOKIE);
}

/** Rejects unauthenticated requests; sets `c.var.user` otherwise. Accepts cookie or Bearer token. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = tokenFrom(c);
  const user = token ? await userForToken(c.var.deps.db, token) : null;
  if (!user) throw new ApiError(401, "unauthenticated", "Sign in required");
  c.set("user", user);
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.user.role !== "admin") throw new ApiError(403, "forbidden", "Admins only");
  await next();
};

const loginLimiter = new RateLimiter(10, 15 * 60_000);

export const authRoutes = new Hono<AppEnv>()
  .post("/register", async (c) => {
    const { env, db } = c.var.deps;
    if (!env.ALLOW_REGISTRATION)
      throw new ApiError(403, "registration_closed", "Registration is closed");
    const input = await body(c, Credentials);
    const user = await register(db, input);
    const session = await createSession(db, user.id, env.SESSION_DAYS);
    setSessionCookie(c, session.token, session.expiresAt, env.NODE_ENV === "production");
    return c.json({ user, token: session.token }, 201);
  })
  .post("/login", async (c) => {
    const { env, db } = c.var.deps;
    const input = await body(c, Credentials.pick({ email: true, password: true }));
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    if (!loginLimiter.check(`${ip}:${input.email.toLowerCase()}`)) {
      throw new ApiError(429, "rate_limited", "Too many attempts. Try again later.");
    }
    const user = await verifyCredentials(db, input.email, input.password);
    const session = await createSession(db, user.id, env.SESSION_DAYS);
    setSessionCookie(c, session.token, session.expiresAt, env.NODE_ENV === "production");
    return c.json({ user, token: session.token });
  })
  .post("/logout", async (c) => {
    const token = tokenFrom(c);
    if (token) await deleteSession(c.var.deps.db, token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  })
  .get("/me", requireUser, (c) => c.json({ user: c.var.user }))
  .post("/change-password", requireUser, async (c) => {
    const input = await body(
      c,
      z.object({ currentPassword: z.string(), newPassword: z.string().min(8).max(200) }),
    );
    await changePassword(c.var.deps.db, c.var.user.id, input.currentPassword, input.newPassword);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

function setSessionCookie(
  c: Parameters<MiddlewareHandler<AppEnv>>[0],
  token: string,
  expires: Date,
  secure: boolean,
) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure,
    path: "/",
    expires,
  });
}
