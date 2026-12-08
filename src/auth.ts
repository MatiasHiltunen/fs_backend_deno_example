import { timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";

const encoder = new TextEncoder();
const PASSWORD_ITERATIONS = 600_000;
const PASSWORD_FORMAT =
  /^pbkdf2-sha256\$600000\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const TOKEN_ISSUER = "fs-backend-deno-example";
const TOKEN_AUDIENCE = "fs-backend-api";
const TOKEN_TTL_SECONDS = 7_200;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function fromHex(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(value.match(/../g)!, (byte) => parseInt(byte, 16));
}

async function derivePassword(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt,
        iterations: PASSWORD_ITERATIONS,
      },
      key,
      256,
    ),
  );
}

/** Version the stored format and use an independent random salt per password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt);
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${hex(salt)}$${hex(hash)}`;
}

export async function verifyPassword(
  password: string,
  stored: string | null,
): Promise<boolean> {
  const parsed = stored?.match(PASSWORD_FORMAT);
  const match = parsed?.[0] === stored ? parsed : null;
  // Unknown accounts and legacy/malformed hashes still perform the slow derivation.
  // The format never supplies an unbounded or attacker-controlled iteration count.
  const salt = match ? fromHex(match[1]) : new Uint8Array(16);
  const expected = match ? fromHex(match[2]) : new Uint8Array(32);
  const actual = await derivePassword(password, salt);
  const equal = timingSafeEqual(actual, expected);
  return Boolean(match) && equal;
}

export interface AuthTokens {
  readonly expiresIn: number;
  issue(user: { id: string; tokenVersion: number }): Promise<string>;
  verify(token: string): Promise<{ sub: string; version: number }>;
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID.test(value);
}

/** Roles stay in PostgreSQL; the token identifies an account and revocation version. */
export function createAuthTokens(
  secret: string,
  now: () => Date = () => new Date(),
): AuthTokens {
  const key = encoder.encode(secret);
  if (key.byteLength < 32) {
    throw new Error("JWT_SECRET must contain at least 32 UTF-8 bytes.");
  }

  return {
    expiresIn: TOKEN_TTL_SECONDS,
    async issue(user) {
      if (!isUuid(user.id) || !isNonnegativeInteger(user.tokenVersion)) {
        throw new Error("Cannot issue a token for an invalid account.");
      }
      const issuedAt = Math.floor(now().getTime() / 1_000);
      return await new SignJWT({ version: user.tokenVersion })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setIssuer(TOKEN_ISSUER)
        .setAudience(TOKEN_AUDIENCE)
        .setSubject(user.id)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + TOKEN_TTL_SECONDS)
        .sign(key);
    },
    async verify(token) {
      try {
        if (!token || token.length > 8_192) {
          throw new Error("Invalid token size.");
        }
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"],
          issuer: TOKEN_ISSUER,
          audience: TOKEN_AUDIENCE,
          typ: "JWT",
          requiredClaims: ["sub", "version", "iat", "exp"],
          maxTokenAge: TOKEN_TTL_SECONDS,
          currentDate: now(),
        });
        if (
          !isUuid(payload.sub) ||
          !isNonnegativeInteger(payload.version) ||
          !isNonnegativeInteger(payload.iat) ||
          !isNonnegativeInteger(payload.exp) ||
          payload.exp <= payload.iat ||
          payload.exp > payload.iat + TOKEN_TTL_SECONDS
        ) {
          throw new Error("Invalid token claims.");
        }
        return { sub: payload.sub, version: payload.version };
      } catch {
        throw new Error("Invalid access token.");
      }
    },
  };
}

export interface AuthLimiterOptions {
  maxAttempts?: number;
  windowMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/** Use the transport peer address, never an untrusted forwarded header. */
export function createAuthLimiter({
  maxAttempts = 20,
  windowMs = 900_000,
  maxEntries = 10_000,
  now = Date.now,
}: AuthLimiterOptions = {}): (address: string) => boolean {
  for (
    const [name, value] of Object.entries({ maxAttempts, windowMs, maxEntries })
  ) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`${name} must be a positive safe integer.`);
    }
  }
  const attempts = new Map<string, { count: number; until: number }>();
  return (address) => {
    const time = now();
    for (const [key, entry] of attempts) {
      if (entry.until <= time) attempts.delete(key);
    }
    let entry = attempts.get(address);
    if (!entry) {
      if (attempts.size >= maxEntries) return false;
      entry = { count: 0, until: time + windowMs };
      attempts.set(address, entry);
    }
    if (entry.count >= maxAttempts) return false;
    entry.count++;
    return true;
  };
}
