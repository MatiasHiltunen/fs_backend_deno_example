import {
  deepStrictEqual as assertEquals,
  notEqual,
  rejects,
  throws,
} from "node:assert/strict";
import { Buffer } from "node:buffer";
import { decodeJwt, SignJWT } from "jose";
import {
  createAuthLimiter,
  createAuthTokens,
  hashPassword,
  verifyPassword,
} from "./auth.ts";

const secret = "test-only-authentication-secret-at-least-32-bytes";
const key = new TextEncoder().encode(secret);
const user = { id: "01934a5b-2c17-7000-8000-000000000001", tokenVersion: 3 };
const nowSeconds = 1_800_000_000;
const fixedNow = () => new Date(nowSeconds * 1_000);

Deno.test("password hashes have independent salts and verify only the exact password", async () => {
  const password = "A long password with å and spaces";
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  notEqual(first, second);
  assertEquals(
    /^pbkdf2-sha256\$600000\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(first),
    true,
  );
  assertEquals(await verifyPassword(password, first), true);
  assertEquals(await verifyPassword(password, second), true);
  assertEquals(await verifyPassword(`${password} `, first), false);
  assertEquals(await verifyPassword(password, `${first}\n`), false);
});

Deno.test("legacy and malformed password hashes fail safely", async () => {
  for (
    const hash of [
      null,
      "",
      "not-a-hash",
      `pbkdf2-sha256$999999999$${"a".repeat(32)}$${"b".repeat(64)}`,
      `pbkdf2-sha256$600000$${"a".repeat(31)}$${"b".repeat(64)}`,
      `pbkdf2-sha256$600000$${"z".repeat(32)}$${"b".repeat(64)}`,
    ]
  ) {
    assertEquals(await verifyPassword("long example password", hash), false);
  }
});

Deno.test("JWT configuration rejects missing and undersized signing secrets", () => {
  for (const value of ["", "a".repeat(31)]) {
    throws(() => createAuthTokens(value), /JWT_SECRET/);
  }
  assertEquals(createAuthTokens("a".repeat(32)).expiresIn, 7_200);
});

Deno.test("JWTs contain account identity and revocation version with a fixed lifetime", async () => {
  const tokens = createAuthTokens(secret, fixedNow);
  const token = await tokens.issue(user);
  assertEquals(await tokens.verify(token), { sub: user.id, version: 3 });
  const payload = decodeJwt(token);
  assertEquals(payload.exp, nowSeconds + 7_200);
  assertEquals(payload.iat, nowSeconds);
  assertEquals(payload.iss, "fs-backend-deno-example");
  assertEquals(payload.aud, "fs-backend-api");
  assertEquals(payload.role, undefined);
  await rejects(tokens.issue({ ...user, tokenVersion: -1 }));
  await rejects(tokens.issue({ ...user, id: "not-a-uuid" }));
  await rejects(tokens.issue({ ...user, id: `${user.id}\n` }));
});

Deno.test("JWT verification rejects tampering, unsigned tokens and the wrong key", async () => {
  const tokens = createAuthTokens(secret, fixedNow);
  const token = await tokens.issue(user);
  const [header, payload, signature] = token.split(".");
  const modified = Buffer.from(JSON.stringify({
    ...JSON.parse(Buffer.from(payload, "base64url").toString()),
    version: 0,
  })).toString("base64url");
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" }))
    .toString("base64url");
  for (
    const candidate of [
      `${header}.${modified}.${signature}`,
      `${none}.${payload}.`,
      "invalid",
    ]
  ) {
    await rejects(tokens.verify(candidate), /Invalid access token/);
  }
  const wrongKey = createAuthTokens(
    "another-test-only-signing-secret-with-32-bytes",
    fixedNow,
  );
  await rejects(wrongKey.verify(token), /Invalid access token/);
});

Deno.test("JWT verification rejects expired tokens at the expiration boundary", async () => {
  let time = nowSeconds;
  const tokens = createAuthTokens(secret, () => new Date(time * 1_000));
  const token = await tokens.issue(user);
  time += 7_199;
  assertEquals(await tokens.verify(token), { sub: user.id, version: 3 });
  time++;
  await rejects(tokens.verify(token), /Invalid access token/);
});

Deno.test("JWT verification requires all claims and validates their domain", async () => {
  const valid = {
    iss: "fs-backend-deno-example",
    aud: "fs-backend-api",
    sub: user.id,
    version: 3,
    iat: nowSeconds,
    exp: nowSeconds + 7_200,
  };
  const invalid: Record<string, unknown>[] = [];
  for (const name of ["iss", "aud", "sub", "version", "iat", "exp"]) {
    const claims: Record<string, unknown> = { ...valid };
    delete claims[name];
    invalid.push(claims);
  }
  invalid.push(
    { ...valid, iss: "another-issuer" },
    { ...valid, aud: "another-service" },
    { ...valid, sub: "another-account" },
    { ...valid, sub: `${user.id}\n` },
    { ...valid, version: "3" },
    { ...valid, version: -1 },
    { ...valid, version: 1.5 },
    { ...valid, iat: nowSeconds + 1 },
    { ...valid, iat: nowSeconds - 7_201 },
    { ...valid, exp: nowSeconds + 7_201 },
    { ...valid, nbf: nowSeconds + 1 },
  );
  const tokens = createAuthTokens(secret, fixedNow);
  for (const claims of invalid) {
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .sign(key);
    await rejects(tokens.verify(token), /Invalid access token/);
  }
  for (
    const protectedHeader of [
      { alg: "HS256" },
      { alg: "HS256", typ: "other" },
      { alg: "HS384", typ: "JWT" },
    ]
  ) {
    const token = await new SignJWT(valid).setProtectedHeader(protectedHeader)
      .sign(key);
    await rejects(tokens.verify(token), /Invalid access token/);
  }
});

Deno.test("authentication limiter bounds attempts per peer and resets after the window", () => {
  let time = 0;
  const allow = createAuthLimiter({
    maxAttempts: 2,
    windowMs: 100,
    now: () => time,
  });
  assertEquals(allow("peer-a"), true);
  assertEquals(allow("peer-a"), true);
  assertEquals(allow("peer-a"), false);
  assertEquals(allow("peer-b"), true);
  time = 99;
  assertEquals(allow("peer-a"), false);
  time = 100;
  assertEquals(allow("peer-a"), true);
});

Deno.test("authentication limiter caps memory without locking out existing peers early", () => {
  let time = 0;
  const allow = createAuthLimiter({
    maxAttempts: 2,
    maxEntries: 1,
    windowMs: 100,
    now: () => time,
  });
  assertEquals(allow("peer-a"), true);
  assertEquals(allow("peer-b"), false);
  assertEquals(allow("peer-a"), true);
  time = 100;
  assertEquals(allow("peer-b"), true);
  for (
    const options of [{ maxAttempts: 0 }, { windowMs: -1 }, { maxEntries: 1.5 }]
  ) {
    throws(() => createAuthLimiter(options), RangeError);
  }
});
