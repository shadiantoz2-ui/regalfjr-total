import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { asc, count, desc, eq, or } from "drizzle-orm";
import {
  isValidStaffEmail,
  normalizeEmail,
  STAFF_LIMITS,
  validateStaffAccountInput,
} from "@/lib/firebase/domain";
import type { StaffAccountView, StaffRole, StaffSessionUser } from "@/lib/types";
import { isDatabaseConfigured } from "../../db/index.ts";
import { attendance, staffAccounts } from "../../db/schema.ts";
import { getDb, getOrCreateSessionSecret } from "./db.server.ts";
import { getMemoryStore } from "./memory-db.server.ts";
import { createSingleflight, TtlCache } from "./request-cache.ts";

export const SESSION_COOKIE_NAME = "rijal_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const DUMMY_SALT = "0123456789abcdef0123456789abcdef";
const sessionUserCache = new TtlCache<StaffSessionUser>(20_000, 200);
const sessionLookupSf = createSingleflight();

function toAccountView(row: {
  id: string;
  name: string;
  username: string;
  email?: string | null;
  firebaseUid?: string | null;
  role: string;
  isPrimaryAdmin: boolean;
  createdAt: string;
  updatedAt: string;
}): StaffAccountView {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    email: row.email ?? null,
    firebaseLinked: Boolean(row.firebaseUid),
    role: row.role === "admin" ? "admin" : "teacher",
    isPrimaryAdmin: row.isPrimaryAdmin,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseOptionalEmailInput(
  rawEmail: string | null | undefined,
): { ok: true; email: string | null } | { ok: false; error: string } {
  if (rawEmail === undefined || rawEmail === null) {
    return { ok: true, email: null };
  }
  const clean = normalizeEmail(rawEmail);
  if (!clean) {
    return { ok: true, email: null };
  }
  if (!isValidStaffEmail(clean)) {
    return { ok: false, error: "صيغة البريد الإلكتروني غير صالحة" };
  }
  return { ok: true, email: clean };
}

function deriveSafeUsernameFromEmail(email: string): string {
  const local = normalizeEmail(email).split("@")[0] ?? "user";
  const cleaned = local.replace(/[^a-z0-9._-]/g, "").slice(0, 32);
  if (cleaned.length >= 2 && STAFF_LIMITS.USERNAME_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return `user_${randomBytes(3).toString("hex")}`;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return { hash, salt };
}

export function verifyPassword(password: string, storedHashHex: string, saltHex: string): boolean {
  if (!password || !storedHashHex || !saltHex) return false;
  try {
    const derived = scryptSync(password, saltHex, 64);
    const stored = Buffer.from(storedHashHex, "hex");
    if (derived.length !== stored.length) return false;
    return timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export function signSessionTokenWithSecret(userId: string, secret: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, iat: nowSec, exp: nowSec + SESSION_TTL_SECONDS }),
    "utf8",
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionTokenWithSecret(token: string, secret: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const payload = parts[0] ?? "";
  const sig = parts[1] ?? "";
  if (!payload || !sig) return null;

  try {
    const expectedSig = createHmac("sha256", secret).update(payload).digest("base64url");
    const sigBuf = Buffer.from(sig, "utf8");
    const expBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sub?: unknown;
      exp?: unknown;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof decoded.sub !== "string" ||
      !decoded.sub ||
      typeof decoded.exp !== "number" ||
      decoded.exp <= nowSec
    ) {
      return null;
    }
    return decoded.sub;
  } catch {
    return null;
  }
}

export async function signSessionToken(userId: string): Promise<string> {
  const secret = await getOrCreateSessionSecret();
  return signSessionTokenWithSecret(userId, secret);
}

export async function verifySessionToken(token: string): Promise<string | null> {
  const secret = await getOrCreateSessionSecret();
  return verifySessionTokenWithSecret(token, secret);
}

function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        out.set(key, decodeURIComponent(val));
      } catch {
        out.set(key, val);
      }
    }
  }
  return out;
}

export function isHttpsRequest(request: Request): boolean {
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto === "https") return true;
  if (forwardedProto === "http") return false;
  const origin = request.headers.get("origin");
  if (origin?.startsWith("https://")) return true;
  const referer = request.headers.get("referer");
  if (referer?.startsWith("https://")) return true;
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function buildSessionCookieHeader(
  request: Request,
  token: string,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const encoded = encodeURIComponent(token);
  if (isHttpsRequest(request)) {
    return `${SESSION_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; Max-Age=${maxAgeSeconds}; Secure; SameSite=None; Partitioned`;
  }
  return `${SESSION_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax`;
}

export function buildClearSessionCookieHeader(request: Request): string {
  if (isHttpsRequest(request)) {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; Secure; SameSite=None; Partitioned`;
  }
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`;
}

function extractBearerSessionToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

export function verifySameOriginMutation(request: Request): boolean {
  if (extractBearerSessionToken(request)) {
    return true;
  }
  if (request.headers.get("x-requested-with") === "rijal-client") {
    return true;
  }
  const origin = request.headers.get("origin");
  const expectedHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase() ||
    request.headers.get("host")?.trim().toLowerCase() ||
    (() => {
      try {
        return new URL(request.url).host.toLowerCase();
      } catch {
        return "";
      }
    })();

  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return Boolean(expectedHost) && originHost === expectedHost;
    } catch {
      return false;
    }
  }

  return false;
}

export async function resolveSession(request: Request): Promise<StaffSessionUser | null> {
  const bearerToken = extractBearerSessionToken(request);
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const cookieToken = cookies.get(SESSION_COOKIE_NAME);

  let userId: string | null = null;
  if (bearerToken) {
    userId = await verifySessionToken(bearerToken);
    if (!userId && bearerToken.split(".").length === 3) {
      const firebaseUser = await resolveSessionFromFirebaseIdToken(bearerToken);
      if (firebaseUser) return firebaseUser;
    }
  }
  if (!userId && cookieToken) {
    userId = await verifySessionToken(cookieToken);
  }
  if (!userId) return null;

  const cached = sessionUserCache.get(userId);
  if (cached) return cached;

  if (!isDatabaseConfigured()) {
    const row = getMemoryStore().staffAccounts.get(userId);
    if (!row) return null;
    const user: StaffSessionUser = {
      id: row.id,
      name: row.name,
      username: row.username,
      email: row.email ?? null,
      firebaseLinked: Boolean(row.firebaseUid),
      role: row.role === "admin" ? "admin" : "teacher",
      isPrimaryAdmin: row.isPrimaryAdmin,
    };
    sessionUserCache.set(userId, user);
    return user;
  }

  try {
    return await sessionLookupSf.run(`session:${userId}`, async () => {
      const db = getDb();
      const rows = await db
        .select({
          id: staffAccounts.id,
          name: staffAccounts.name,
          username: staffAccounts.username,
          email: staffAccounts.email,
          firebaseUid: staffAccounts.firebaseUid,
          role: staffAccounts.role,
          isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
        })
        .from(staffAccounts)
        .where(eq(staffAccounts.id, userId))
        .limit(1);

      const row = rows[0];
      if (!row) return null;

      const user: StaffSessionUser = {
        id: row.id,
        name: row.name,
        username: row.username,
        email: row.email ?? null,
        firebaseLinked: Boolean(row.firebaseUid),
        role: row.role === "admin" ? "admin" : "teacher",
        isPrimaryAdmin: row.isPrimaryAdmin,
      };
      sessionUserCache.set(userId, user);
      return user;
    });
  } catch (error) {
    console.error("Failed to resolve staff session:", error);
    throw new Error("تعذّر التحقق من الجلسة في قاعدة البيانات", { cause: error });
  }
}

async function resolveSessionFromFirebaseIdToken(
  idToken: string,
): Promise<StaffSessionUser | null> {
  try {
    const { verifyFirebaseIdToken } = await import("../firebase-admin.ts");
    const decoded = await verifyFirebaseIdToken(idToken);
    if (!decoded?.uid || decoded.email_verified !== true) return null;

    if (!isDatabaseConfigured()) {
      const row = Array.from(getMemoryStore().staffAccounts.values()).find(
        (a) => a.firebaseUid === decoded.uid,
      );
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        username: row.username,
        email: row.email ?? null,
        firebaseLinked: true,
        role: row.role === "admin" ? "admin" : "teacher",
        isPrimaryAdmin: row.isPrimaryAdmin,
      };
    }

    const db = getDb();
    const rows = await db
      .select({
        id: staffAccounts.id,
        name: staffAccounts.name,
        username: staffAccounts.username,
        email: staffAccounts.email,
        firebaseUid: staffAccounts.firebaseUid,
        role: staffAccounts.role,
        isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
      })
      .from(staffAccounts)
      .where(eq(staffAccounts.firebaseUid, decoded.uid))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      username: row.username,
      email: row.email ?? null,
      firebaseLinked: Boolean(row.firebaseUid),
      role: row.role === "admin" ? "admin" : "teacher",
      isPrimaryAdmin: row.isPrimaryAdmin,
    };
  } catch {
    return null;
  }
}

export async function authenticateOrBootstrapWithFirebaseToken(
  idToken: string,
): Promise<
  | { ok: true; user: StaffSessionUser; bootstrapped?: boolean }
  | { ok: false; error: string; status: number }
> {
  const { verifyFirebaseIdToken } = await import("../firebase-admin.ts");
  const decoded = await verifyFirebaseIdToken(idToken);
  if (!decoded?.uid || !decoded.email) {
    return { ok: false, error: "تعذّر التحقق من رمز دخول Firebase", status: 401 };
  }
  if (decoded.email_verified !== true) {
    return { ok: false, error: "يجب أن يكون البريد الإلكتروني موثّقاً للدخول", status: 403 };
  }

  const cleanEmail = normalizeEmail(decoded.email);
  const displayName =
    typeof decoded["name"] === "string" && decoded["name"].trim().length >= 2
      ? decoded["name"].trim().slice(0, STAFF_LIMITS.NAME_MAX)
      : (cleanEmail.split("@")[0] ?? "مدير").slice(0, STAFF_LIMITS.NAME_MAX);

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const matched = Array.from(mem.staffAccounts.values()).find(
      (a) => a.firebaseUid === decoded.uid || (a.email && normalizeEmail(a.email) === cleanEmail),
    );
    if (matched) {
      const nowIso = new Date().toISOString();
      mem.staffAccounts.set(matched.id, {
        ...matched,
        firebaseUid: matched.firebaseUid ?? decoded.uid,
        email: matched.email ?? cleanEmail,
        updatedAt: nowIso,
      });
      const user: StaffSessionUser = {
        id: matched.id,
        name: matched.name,
        username: matched.username,
        email: matched.email ?? cleanEmail,
        firebaseLinked: true,
        role: matched.role === "admin" ? "admin" : "teacher",
        isPrimaryAdmin: matched.isPrimaryAdmin,
      };
      sessionUserCache.set(matched.id, user);
      return { ok: true, user };
    }

    if (mem.staffAccounts.size === 0) {
      const id = randomUUID();
      const nowIso = new Date().toISOString();
      const username = deriveSafeUsernameFromEmail(cleanEmail);
      const { hash, salt } = hashPassword(randomBytes(24).toString("hex"));
      mem.staffAccounts.set(id, {
        id,
        name: displayName,
        username,
        email: cleanEmail,
        firebaseUid: decoded.uid,
        passwordHash: hash,
        passwordSalt: salt,
        role: "admin",
        isPrimaryAdmin: true,
        createdById: id,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const user: StaffSessionUser = {
        id,
        name: displayName,
        username,
        email: cleanEmail,
        firebaseLinked: true,
        role: "admin",
        isPrimaryAdmin: true,
      };
      sessionUserCache.set(id, user);
      return { ok: true, user, bootstrapped: true };
    }

    return {
      ok: false,
      error:
        "هذا البريد الإلكتروني غير مسجّل ضمن الطاقم المصرح له، اطلب من المدير إضافته من صفحة الإدارة",
      status: 403,
    };
  }

  try {
    const db = getDb();
    return await db.transaction(async (tx) => {
      const matches = await tx
        .select({
          id: staffAccounts.id,
          name: staffAccounts.name,
          username: staffAccounts.username,
          email: staffAccounts.email,
          firebaseUid: staffAccounts.firebaseUid,
          role: staffAccounts.role,
          isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
        })
        .from(staffAccounts)
        .where(or(eq(staffAccounts.firebaseUid, decoded.uid), eq(staffAccounts.email, cleanEmail)))
        .limit(1);

      const matched = matches[0];
      if (matched) {
        const nowIso = new Date().toISOString();
        if (!matched.firebaseUid || !matched.email) {
          await tx
            .update(staffAccounts)
            .set({
              firebaseUid: matched.firebaseUid ?? decoded.uid,
              email: matched.email ?? cleanEmail,
              updatedAt: nowIso,
            })
            .where(eq(staffAccounts.id, matched.id));
        }

        const user: StaffSessionUser = {
          id: matched.id,
          name: matched.name,
          username: matched.username,
          email: matched.email ?? cleanEmail,
          firebaseLinked: true,
          role: matched.role === "admin" ? "admin" : "teacher",
          isPrimaryAdmin: matched.isPrimaryAdmin,
        };
        sessionUserCache.set(matched.id, user);
        return { ok: true, user } as const;
      }

      const existingCount = await tx.select({ cnt: count() }).from(staffAccounts);
      if (Number(existingCount[0]?.cnt ?? 0) === 0) {
        const id = randomUUID();
        const nowIso = new Date().toISOString();
        const username = deriveSafeUsernameFromEmail(cleanEmail);
        const { hash, salt } = hashPassword(randomBytes(24).toString("hex"));

        await tx.insert(staffAccounts).values({
          id,
          name: displayName,
          username,
          email: cleanEmail,
          firebaseUid: decoded.uid,
          passwordHash: hash,
          passwordSalt: salt,
          role: "admin",
          isPrimaryAdmin: true,
          createdById: id,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        const user: StaffSessionUser = {
          id,
          name: displayName,
          username,
          email: cleanEmail,
          firebaseLinked: true,
          role: "admin",
          isPrimaryAdmin: true,
        };
        sessionUserCache.set(id, user);
        return { ok: true, user, bootstrapped: true } as const;
      }

      return {
        ok: false,
        error:
          "هذا البريد الإلكتروني غير مسجّل ضمن الطاقم المصرح له، اطلب من المدير إضافته من صفحة الإدارة",
        status: 403,
      } as const;
    });
  } catch (error) {
    console.error("Firebase staff login failed:", error);
    throw new Error("تعذّر التحقق من حساب Firebase في قاعدة البيانات", { cause: error });
  }
}

export async function linkFirebaseAccountToStaff(
  staffId: string,
  idToken: string,
): Promise<{ ok: true; user: StaffSessionUser } | { ok: false; error: string; status: number }> {
  const { verifyFirebaseIdToken } = await import("../firebase-admin.ts");
  const decoded = await verifyFirebaseIdToken(idToken);
  if (!decoded?.uid || !decoded.email) {
    return { ok: false, error: "تعذّر التحقق من حساب Google", status: 401 };
  }
  if (decoded.email_verified !== true) {
    return { ok: false, error: "البريد الإلكتروني غير موثّق", status: 403 };
  }

  const cleanEmail = normalizeEmail(decoded.email);
  const nowIso = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const conflict = Array.from(mem.staffAccounts.values()).find(
      (a) =>
        a.id !== staffId &&
        (a.firebaseUid === decoded.uid || (a.email && normalizeEmail(a.email) === cleanEmail)),
    );
    if (conflict) {
      return { ok: false, error: "حساب Google هذا مرتبط بحساب طاقم آخر بالفعل", status: 409 };
    }
    const target = mem.staffAccounts.get(staffId);
    if (!target) return { ok: false, error: "الحساب غير موجود", status: 404 };
    mem.staffAccounts.set(staffId, {
      ...target,
      firebaseUid: decoded.uid,
      email: cleanEmail,
      updatedAt: nowIso,
    });
    const user: StaffSessionUser = {
      id: target.id,
      name: target.name,
      username: target.username,
      email: cleanEmail,
      firebaseLinked: true,
      role: target.role === "admin" ? "admin" : "teacher",
      isPrimaryAdmin: target.isPrimaryAdmin,
    };
    sessionUserCache.set(staffId, user);
    return { ok: true, user };
  }

  try {
    const db = getDb();
    const conflicts = await db
      .select({ id: staffAccounts.id })
      .from(staffAccounts)
      .where(or(eq(staffAccounts.firebaseUid, decoded.uid), eq(staffAccounts.email, cleanEmail)));

    if (conflicts.some((c) => c.id !== staffId)) {
      return { ok: false, error: "حساب Google هذا مرتبط بحساب طاقم آخر بالفعل", status: 409 };
    }

    const updated = await db
      .update(staffAccounts)
      .set({
        firebaseUid: decoded.uid,
        email: cleanEmail,
        updatedAt: nowIso,
      })
      .where(eq(staffAccounts.id, staffId))
      .returning({
        id: staffAccounts.id,
        name: staffAccounts.name,
        username: staffAccounts.username,
        email: staffAccounts.email,
        firebaseUid: staffAccounts.firebaseUid,
        role: staffAccounts.role,
        isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
      });

    const row = updated[0];
    if (!row) return { ok: false, error: "الحساب غير موجود", status: 404 };

    const user: StaffSessionUser = {
      id: row.id,
      name: row.name,
      username: row.username,
      email: row.email ?? cleanEmail,
      firebaseLinked: Boolean(row.firebaseUid),
      role: row.role === "admin" ? "admin" : "teacher",
      isPrimaryAdmin: row.isPrimaryAdmin,
    };
    sessionUserCache.set(staffId, user);
    return { ok: true, user };
  } catch (error) {
    console.error("Failed to link Firebase account to staff:", error);
    throw new Error("تعذّر ربط حساب Google", { cause: error });
  }
}

export async function hasAnyStaffAccount(): Promise<boolean> {
  if (!isDatabaseConfigured()) {
    return getMemoryStore().staffAccounts.size > 0;
  }
  try {
    const db = getDb();
    const rows = await db.select({ cnt: count() }).from(staffAccounts);
    return Number(rows[0]?.cnt ?? 0) > 0;
  } catch (error) {
    console.error("Failed to check staff accounts existence:", error);
    throw new Error("تعذّر التحقق من حسابات الإدارة", { cause: error });
  }
}

export async function setupPrimaryAdmin(input: {
  name: string;
  username: string;
  password: string;
}): Promise<{ ok: true; user: StaffSessionUser } | { ok: false; error: string; status: number }> {
  const validated = validateStaffAccountInput({
    name: input.name,
    username: input.username,
    password: input.password,
    role: "admin",
    requirePassword: true,
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error, status: 400 };
  }

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    if (mem.staffAccounts.size > 0) {
      return {
        ok: false,
        error: "تم إعداد حساب المدير الأساسي مسبقاً، سجّل الدخول باسم المستخدم وكلمة المرور",
        status: 409,
      };
    }
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const { hash, salt } = hashPassword(input.password);
    const cleanUsername = normalizeUsername(input.username);
    mem.staffAccounts.set(id, {
      id,
      name: validated.name,
      username: cleanUsername,
      passwordHash: hash,
      passwordSalt: salt,
      role: "admin",
      isPrimaryAdmin: true,
      createdById: id,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return {
      ok: true,
      user: {
        id,
        name: validated.name,
        username: cleanUsername,
        role: "admin",
        isPrimaryAdmin: true,
      },
    };
  }

  try {
    const db = getDb();
    return await db.transaction(async (tx) => {
      const existing = await tx.select({ cnt: count() }).from(staffAccounts);
      if (Number(existing[0]?.cnt ?? 0) > 0) {
        return {
          ok: false,
          error: "تم إعداد حساب المدير الأساسي مسبقاً، سجّل الدخول باسم المستخدم وكلمة المرور",
          status: 409,
        } as const;
      }

      const id = randomUUID();
      const nowIso = new Date().toISOString();
      const { hash, salt } = hashPassword(input.password);
      const cleanUsername = normalizeUsername(input.username);

      await tx.insert(staffAccounts).values({
        id,
        name: validated.name,
        username: cleanUsername,
        passwordHash: hash,
        passwordSalt: salt,
        role: "admin",
        isPrimaryAdmin: true,
        createdById: id,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      return {
        ok: true,
        user: {
          id,
          name: validated.name,
          username: cleanUsername,
          role: "admin",
          isPrimaryAdmin: true,
        },
      } as const;
    });
  } catch (error) {
    console.error("Primary admin setup failed:", error);
    throw new Error("تعذّر إنشاء حساب المدير الأساسي", { cause: error });
  }
}

export async function authenticateStaffCredentials(input: {
  username: string;
  password: string;
}): Promise<StaffSessionUser | null> {
  const cleanUsername = normalizeUsername(input.username);
  if (!cleanUsername || !input.password) {
    return null;
  }

  if (!isDatabaseConfigured()) {
    const row = Array.from(getMemoryStore().staffAccounts.values()).find(
      (a) => a.username === cleanUsername,
    );
    if (!row) {
      scryptSync(input.password, DUMMY_SALT, 64);
      return null;
    }
    if (!verifyPassword(input.password, row.passwordHash, row.passwordSalt)) {
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      username: row.username,
      email: row.email ?? null,
      firebaseLinked: Boolean(row.firebaseUid),
      role: row.role === "admin" ? "admin" : "teacher",
      isPrimaryAdmin: row.isPrimaryAdmin,
    };
  }

  try {
    const db = getDb();
    const rows = await db
      .select({
        id: staffAccounts.id,
        name: staffAccounts.name,
        username: staffAccounts.username,
        email: staffAccounts.email,
        firebaseUid: staffAccounts.firebaseUid,
        passwordHash: staffAccounts.passwordHash,
        passwordSalt: staffAccounts.passwordSalt,
        role: staffAccounts.role,
        isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
      })
      .from(staffAccounts)
      .where(eq(staffAccounts.username, cleanUsername))
      .limit(1);

    const row = rows[0];
    if (!row) {
      scryptSync(input.password, DUMMY_SALT, 64);
      return null;
    }

    if (!verifyPassword(input.password, row.passwordHash, row.passwordSalt)) {
      return null;
    }

    return {
      id: row.id,
      name: row.name,
      username: row.username,
      email: row.email ?? null,
      firebaseLinked: Boolean(row.firebaseUid),
      role: row.role === "admin" ? "admin" : "teacher",
      isPrimaryAdmin: row.isPrimaryAdmin,
    };
  } catch (error) {
    console.error("Staff credential verification failed:", error);
    throw new Error("تعذّر التحقق من بيانات الدخول", { cause: error });
  }
}

export async function listStaffAccounts(): Promise<StaffAccountView[]> {
  if (!isDatabaseConfigured()) {
    return Array.from(getMemoryStore().staffAccounts.values())
      .map(toAccountView)
      .sort((a, b) => {
        if (a.isPrimaryAdmin !== b.isPrimaryAdmin) return a.isPrimaryAdmin ? -1 : 1;
        return a.name.localeCompare(b.name, "ar");
      });
  }

  try {
    const db = getDb();
    const rows = await db
      .select({
        id: staffAccounts.id,
        name: staffAccounts.name,
        username: staffAccounts.username,
        email: staffAccounts.email,
        firebaseUid: staffAccounts.firebaseUid,
        role: staffAccounts.role,
        isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
        createdAt: staffAccounts.createdAt,
        updatedAt: staffAccounts.updatedAt,
      })
      .from(staffAccounts)
      .orderBy(desc(staffAccounts.isPrimaryAdmin), asc(staffAccounts.createdAt));

    return rows.map(toAccountView).sort((a, b) => {
      if (a.isPrimaryAdmin !== b.isPrimaryAdmin) return a.isPrimaryAdmin ? -1 : 1;
      return a.name.localeCompare(b.name, "ar");
    });
  } catch (error) {
    console.error("Failed to list staff accounts:", error);
    throw new Error("تعذّر تحميل قائمة الحسابات", { cause: error });
  }
}

export async function createStaffAccount(
  actorId: string,
  input: {
    name: string;
    username: string;
    password: string;
    role: StaffRole;
    email?: string | null;
  },
): Promise<{ ok: true; account: StaffAccountView } | { ok: false; error: string; status: number }> {
  const validated = validateStaffAccountInput({
    name: input.name,
    username: input.username,
    password: input.password,
    role: input.role,
    requirePassword: true,
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error, status: 400 };
  }

  const emailCheck = parseOptionalEmailInput(input.email);
  if (!emailCheck.ok) {
    return { ok: false, error: emailCheck.error, status: 400 };
  }

  const cleanUsername = normalizeUsername(input.username);

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const existing = Array.from(mem.staffAccounts.values()).find(
      (a) => a.username === cleanUsername,
    );
    if (existing) {
      return { ok: false, error: "اسم المستخدم هذا مسجّل مسبقاً", status: 409 };
    }
    if (
      emailCheck.email &&
      Array.from(mem.staffAccounts.values()).some((a) => a.email === emailCheck.email)
    ) {
      return { ok: false, error: "البريد الإلكتروني مسجّل لحساب آخر مسبقاً", status: 409 };
    }
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const { hash, salt } = hashPassword(input.password);
    mem.staffAccounts.set(id, {
      id,
      name: validated.name,
      username: cleanUsername,
      email: emailCheck.email,
      firebaseUid: null,
      passwordHash: hash,
      passwordSalt: salt,
      role: validated.role,
      isPrimaryAdmin: false,
      createdById: actorId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return {
      ok: true,
      account: {
        id,
        name: validated.name,
        username: cleanUsername,
        email: emailCheck.email,
        firebaseLinked: false,
        role: validated.role,
        isPrimaryAdmin: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
  }

  try {
    const db = getDb();
    const existing = await db
      .select({
        id: staffAccounts.id,
        username: staffAccounts.username,
        email: staffAccounts.email,
      })
      .from(staffAccounts)
      .where(
        emailCheck.email
          ? or(eq(staffAccounts.username, cleanUsername), eq(staffAccounts.email, emailCheck.email))
          : eq(staffAccounts.username, cleanUsername),
      )
      .limit(1);

    if (existing.length > 0) {
      const clash = existing[0]!;
      return {
        ok: false,
        error:
          clash.username === cleanUsername
            ? "اسم المستخدم هذا مسجّل مسبقاً"
            : "البريد الإلكتروني مسجّل لحساب آخر مسبقاً",
        status: 409,
      };
    }

    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const { hash, salt } = hashPassword(input.password);

    await db.insert(staffAccounts).values({
      id,
      name: validated.name,
      username: cleanUsername,
      email: emailCheck.email,
      firebaseUid: null,
      passwordHash: hash,
      passwordSalt: salt,
      role: validated.role,
      isPrimaryAdmin: false,
      createdById: actorId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return {
      ok: true,
      account: {
        id,
        name: validated.name,
        username: cleanUsername,
        email: emailCheck.email,
        firebaseLinked: false,
        role: validated.role,
        isPrimaryAdmin: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
  } catch (error) {
    console.error("Failed to create staff account:", error);
    throw new Error("تعذّر إنشاء الحساب الجديد", { cause: error });
  }
}

export async function updateStaffAccount(
  actorId: string,
  accountId: string,
  patch: { name?: string; role?: StaffRole; password?: string; email?: string | null },
): Promise<{ ok: true; account: StaffAccountView } | { ok: false; error: string; status: number }> {
  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const target = mem.staffAccounts.get(accountId);
    if (!target) {
      return { ok: false, error: "الحساب غير موجود", status: 404 };
    }

    const targetRole: StaffRole = target.role === "admin" ? "admin" : "teacher";
    const nextName = patch.name !== undefined ? patch.name : target.name;
    const nextRole: StaffRole = patch.role !== undefined ? patch.role : targetRole;
    const hasNewPassword = typeof patch.password === "string" && patch.password.length > 0;

    let nextEmail = target.email ?? null;
    if (patch.email !== undefined) {
      const emailCheck = parseOptionalEmailInput(patch.email);
      if (!emailCheck.ok) return { ok: false, error: emailCheck.error, status: 400 };
      if (
        emailCheck.email &&
        Array.from(mem.staffAccounts.values()).some(
          (a) => a.id !== target.id && a.email === emailCheck.email,
        )
      ) {
        return { ok: false, error: "البريد الإلكتروني مستخدم لحساب آخر", status: 409 };
      }
      nextEmail = emailCheck.email;
    }

    const validated = validateStaffAccountInput({
      name: nextName,
      username: target.username,
      ...(hasNewPassword ? { password: patch.password } : {}),
      role: nextRole,
      requirePassword: hasNewPassword,
    });
    if (!validated.ok) {
      return { ok: false, error: validated.error, status: 400 };
    }

    if (hasNewPassword) {
      const pwd = patch.password ?? "";
      if (pwd.length < STAFF_LIMITS.PASSWORD_MIN || pwd.length > STAFF_LIMITS.PASSWORD_MAX) {
        return { ok: false, error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل", status: 400 };
      }
    }

    if (target.isPrimaryAdmin && validated.role !== "admin") {
      return { ok: false, error: "لا يمكن تغيير دور المدير الأساسي", status: 403 };
    }
    if (target.id === actorId && validated.role !== "admin") {
      return { ok: false, error: "لا يمكنك إلغاء صلاحية الإدارة عن حسابك الحالي", status: 403 };
    }

    const nowIso = new Date().toISOString();
    let passwordHash = target.passwordHash;
    let passwordSalt = target.passwordSalt;
    if (hasNewPassword && patch.password) {
      const next = hashPassword(patch.password);
      passwordHash = next.hash;
      passwordSalt = next.salt;
    }

    const nextFirebaseUid =
      nextEmail !== (target.email ?? null) ? null : (target.firebaseUid ?? null);

    mem.staffAccounts.set(target.id, {
      ...target,
      name: validated.name,
      email: nextEmail,
      firebaseUid: nextFirebaseUid,
      role: validated.role,
      passwordHash,
      passwordSalt,
      updatedAt: nowIso,
    });
    for (const att of mem.attendance.values()) {
      if (att.recordedById === target.id) {
        att.recordedByName = validated.name;
      }
    }
    sessionUserCache.delete(target.id);
    return {
      ok: true,
      account: {
        id: target.id,
        name: validated.name,
        username: target.username,
        email: nextEmail,
        firebaseLinked: Boolean(nextFirebaseUid),
        role: validated.role,
        isPrimaryAdmin: target.isPrimaryAdmin,
        createdAt: target.createdAt,
        updatedAt: nowIso,
      },
    };
  }

  try {
    const db = getDb();
    const targetRows = await db
      .select({
        id: staffAccounts.id,
        name: staffAccounts.name,
        username: staffAccounts.username,
        email: staffAccounts.email,
        firebaseUid: staffAccounts.firebaseUid,
        role: staffAccounts.role,
        isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
        createdAt: staffAccounts.createdAt,
        updatedAt: staffAccounts.updatedAt,
      })
      .from(staffAccounts)
      .where(eq(staffAccounts.id, accountId))
      .limit(1);

    const target = targetRows[0];
    if (!target) {
      return { ok: false, error: "الحساب غير موجود", status: 404 };
    }

    const targetRole: StaffRole = target.role === "admin" ? "admin" : "teacher";
    const nextName = patch.name !== undefined ? patch.name : target.name;
    const nextRole: StaffRole = patch.role !== undefined ? patch.role : targetRole;
    const hasNewPassword = typeof patch.password === "string" && patch.password.length > 0;

    let nextEmail = target.email ?? null;
    if (patch.email !== undefined) {
      const emailCheck = parseOptionalEmailInput(patch.email);
      if (!emailCheck.ok) return { ok: false, error: emailCheck.error, status: 400 };
      if (emailCheck.email) {
        const dupEmail = await db
          .select({ id: staffAccounts.id })
          .from(staffAccounts)
          .where(eq(staffAccounts.email, emailCheck.email))
          .limit(1);
        if (dupEmail[0] && dupEmail[0].id !== target.id) {
          return { ok: false, error: "البريد الإلكتروني مستخدم لحساب آخر", status: 409 };
        }
      }
      nextEmail = emailCheck.email;
    }

    const validated = validateStaffAccountInput({
      name: nextName,
      username: target.username,
      ...(hasNewPassword ? { password: patch.password } : {}),
      role: nextRole,
      requirePassword: hasNewPassword,
    });
    if (!validated.ok) {
      return { ok: false, error: validated.error, status: 400 };
    }

    if (hasNewPassword) {
      const pwd = patch.password ?? "";
      if (pwd.length < STAFF_LIMITS.PASSWORD_MIN || pwd.length > STAFF_LIMITS.PASSWORD_MAX) {
        return { ok: false, error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل", status: 400 };
      }
    }

    if (target.isPrimaryAdmin && validated.role !== "admin") {
      return { ok: false, error: "لا يمكن تغيير دور المدير الأساسي", status: 403 };
    }
    if (target.id === actorId && validated.role !== "admin") {
      return { ok: false, error: "لا يمكنك إلغاء صلاحية الإدارة عن حسابك الحالي", status: 403 };
    }

    const nextFirebaseUid =
      nextEmail !== (target.email ?? null) ? null : (target.firebaseUid ?? null);

    const nowIso = new Date().toISOString();
    await db.transaction(async (tx) => {
      if (hasNewPassword && patch.password) {
        const { hash, salt } = hashPassword(patch.password);
        await tx
          .update(staffAccounts)
          .set({
            name: validated.name,
            email: nextEmail,
            firebaseUid: nextFirebaseUid,
            role: validated.role,
            passwordHash: hash,
            passwordSalt: salt,
            updatedAt: nowIso,
          })
          .where(eq(staffAccounts.id, target.id));
      } else {
        await tx
          .update(staffAccounts)
          .set({
            name: validated.name,
            email: nextEmail,
            firebaseUid: nextFirebaseUid,
            role: validated.role,
            updatedAt: nowIso,
          })
          .where(eq(staffAccounts.id, target.id));
      }

      await tx
        .update(attendance)
        .set({ recordedByName: validated.name })
        .where(eq(attendance.recordedById, target.id));
    });

    sessionUserCache.delete(target.id);
    return {
      ok: true,
      account: {
        id: target.id,
        name: validated.name,
        username: target.username,
        email: nextEmail,
        firebaseLinked: Boolean(nextFirebaseUid),
        role: validated.role,
        isPrimaryAdmin: target.isPrimaryAdmin,
        createdAt: target.createdAt,
        updatedAt: nowIso,
      },
    };
  } catch (error) {
    console.error("Failed to update staff account:", error);
    throw new Error("تعذّر تحديث بيانات الحساب", { cause: error });
  }
}

export async function deleteStaffAccount(
  actorId: string,
  accountId: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const target = mem.staffAccounts.get(accountId);
    if (!target) {
      return { ok: false, error: "الحساب غير موجود", status: 404 };
    }
    if (target.id === actorId) {
      return { ok: false, error: "لا يمكنك حذف حسابك الحالي", status: 403 };
    }
    if (target.isPrimaryAdmin) {
      return { ok: false, error: "لا يمكن حذف حساب المدير الأساسي", status: 403 };
    }
    mem.staffAccounts.delete(target.id);
    sessionUserCache.delete(target.id);
    return { ok: true };
  }

  try {
    const db = getDb();
    const targetRows = await db
      .select({
        id: staffAccounts.id,
        isPrimaryAdmin: staffAccounts.isPrimaryAdmin,
      })
      .from(staffAccounts)
      .where(eq(staffAccounts.id, accountId))
      .limit(1);

    const target = targetRows[0];
    if (!target) {
      return { ok: false, error: "الحساب غير موجود", status: 404 };
    }
    if (target.id === actorId) {
      return { ok: false, error: "لا يمكنك حذف حسابك الحالي", status: 403 };
    }
    if (target.isPrimaryAdmin) {
      return { ok: false, error: "لا يمكن حذف حساب المدير الأساسي", status: 403 };
    }

    await db.delete(staffAccounts).where(eq(staffAccounts.id, target.id));
    sessionUserCache.delete(target.id);
    return { ok: true };
  } catch (error) {
    console.error("Failed to delete staff account:", error);
    throw new Error("تعذّر حذف الحساب", { cause: error });
  }
}
