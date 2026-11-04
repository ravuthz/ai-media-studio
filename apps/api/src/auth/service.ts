import { type Db, sessions, users } from "@ams/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { AuthUser } from "../deps";
import { ApiError } from "../http";

/**
 * Sessions are random 32-byte tokens. The client holds the token; the database
 * holds only its SHA-256, so a leaked table cannot be replayed.
 */

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Buffer.from(digest).toString("hex");
}

function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

const publicUser = (u: {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
}): AuthUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
});

export async function register(
  db: Db,
  input: { email: string; password: string; name?: string | undefined },
): Promise<AuthUser> {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await Bun.password.hash(input.password, { algorithm: "argon2id" });
  // The first account administers the instance. No seeded credentials exist.
  const rows = await db
    .insert(users)
    .values({
      email,
      name: input.name?.trim() ?? "",
      passwordHash,
      role: sql`CASE WHEN EXISTS (SELECT 1 FROM users) THEN 'user' ELSE 'admin' END`,
    })
    .onConflictDoNothing({ target: users.email })
    .returning();
  const user = rows[0];
  if (!user) throw new ApiError(409, "email_taken", "An account with this email already exists");
  return publicUser(user);
}

export async function verifyCredentials(
  db: Db,
  email: string,
  password: string,
): Promise<AuthUser> {
  const user = await db.query.users.findFirst({
    where: eq(users.email, email.trim().toLowerCase()),
  });
  // Verify against a dummy hash when the user is missing so timing does not reveal which emails exist.
  const ok = await Bun.password.verify(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok)
    throw new ApiError(401, "invalid_credentials", "Email or password is incorrect");
  return publicUser(user);
}

const DUMMY_HASH = await Bun.password.hash("not-a-real-password", { algorithm: "argon2id" });

export async function createSession(db: Db, userId: string, days: number) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + days * 86_400_000);
  await db.insert(sessions).values({ tokenHash: await hashToken(token), userId, expiresAt });
  return { token, expiresAt };
}

export async function userForToken(db: Db, token: string): Promise<AuthUser | null> {
  const rows = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, await hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return rows[0] ?? null;
}

export async function deleteSession(db: Db, token: string) {
  await db.delete(sessions).where(eq(sessions.tokenHash, await hashToken(token)));
}

export async function changePassword(db: Db, userId: string, current: string, next: string) {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user || !(await Bun.password.verify(current, user.passwordHash))) {
    throw new ApiError(400, "invalid_password", "Current password is incorrect");
  }
  await db
    .update(users)
    .set({ passwordHash: await Bun.password.hash(next, { algorithm: "argon2id" }) })
    .where(eq(users.id, userId));
  // Sign out everywhere else.
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Simple fixed-window limiter for login attempts, per key. In-memory: one API process. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  check(key: string): boolean {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 10_000) this.prune(now);
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  private prune(now: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}
