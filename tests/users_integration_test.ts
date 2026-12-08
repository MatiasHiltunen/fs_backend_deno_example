import {
  deepStrictEqual as assertEquals,
  ok as assert,
} from "node:assert/strict";
import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import {
  AccountConflictError,
  type PublicUser,
  type Role,
} from "../src/accounts.ts";
import { createHandler } from "../src/app.ts";
import { createAuthTokens, hashPassword, verifyPassword } from "../src/auth.ts";
import { accountStore, db } from "../src/prisma/users.ts";
import { taskStore } from "../src/prisma/tasks.ts";
import type { Task } from "../src/tasks.ts";

const password = "Integration password 2026!";
const nextPassword = "Changed integration password 2026!";
const tokens = createAuthTokens(
  "integration-only-jwt-secret-at-least-32-bytes",
);

interface Session {
  token: string;
  tokenType: string;
  expiresIn: number;
  user: PublicUser;
}

function assertNoPrivateFields(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoPrivateFields(item);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      assert(
        !["password", "passwordHash", "tokenVersion"].includes(key),
        `Private response field: ${key}`,
      );
      assertNoPrivateFields(item);
    }
  }
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.text();
  assertEquals(response.status, status, body);
  const value = JSON.parse(body);
  assertNoPrivateFields(value);
  return value as T;
}

async function empty(response: Response, status = 204): Promise<void> {
  const body = await response.text();
  assertEquals(response.status, status, body);
  assertEquals(body, "");
}

// Run only against an initialized, dedicated test database. Cleanup is scoped to
// this run's generated IDs/emails; no existing accounts or tasks are removed.
Deno.test("PostgreSQL: authenticated pagination, account lifecycle and concurrent RBAC invariants", async (t) => {
  const prefix = `hegel-${crypto.randomUUID()}`;
  const fixtureEmails = new Set<string>();
  const fixtureIds = new Set<string>();
  let server: Deno.HttpServer<Deno.NetAddr> | undefined;
  let baseUrl = "";

  function fixtureEmail(label: string): string {
    const email = `${prefix}-${label}@example.test`;
    fixtureEmails.add(email);
    return email;
  }

  async function createFixture(
    label: string,
    role: Role,
    passwordHash: string,
  ) {
    const user = await accountStore.createUser({
      email: fixtureEmail(label),
      name: label,
      username: label,
      passwordHash,
      role,
    });
    fixtureIds.add(user.id);
    return user;
  }

  function request(
    path: string,
    method = "GET",
    body?: unknown,
    token?: string,
  ) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function login(
    email: string,
    loginPassword = password,
  ): Promise<Session> {
    const session = await json<Session>(
      await request("/api/login", "POST", {
        email,
        password: loginPassword,
      }),
    );
    assertEquals(session.tokenType, "Bearer");
    assertEquals(session.expiresIn, 7_200);
    return session;
  }

  async function currentActiveAdmins() {
    return await db.orm.public.User.where({ role: "admin", active: true })
      .select("id").all();
  }

  // Fail the parent test immediately after a failed step, avoiding misleading
  // follow-on failures while still always shutting down and cleaning fixtures.
  async function step(name: string, action: () => Promise<void>) {
    assert(await t.step(name, action), `Failed step: ${name}`);
  }

  try {
    assertEquals(
      (await currentActiveAdmins()).length,
      0,
      "Integration tests need a dedicated database without existing active admins.",
    );
    const initialHash = await hashPassword(password);
    const admin = await createFixture("admin", "admin", initialHash);
    const editor = await createFixture("editor", "editor", initialHash);
    const viewer = await createFixture("viewer", "viewer", initialHash);
    const legacyEmail = fixtureEmail("legacy");
    const legacy = await db.orm.public.User.create({
      email: ` ${legacyEmail.toUpperCase()} `,
      name: "Legacy account",
    });
    fixtureIds.add(legacy.id);

    const handler = createHandler({
      accounts: accountStore,
      tasks: taskStore,
      tokens,
      allowAuthAttempt: () => true,
    });
    server = Deno.serve({
      hostname: "127.0.0.1",
      port: 0,
      onListen() {},
    }, (request, info) => handler(request, info.remoteAddr.hostname));
    baseUrl = `http://127.0.0.1:${server.addr.port}`;
    const adminToken = (await login(admin.email)).token;
    const editorToken = (await login(editor.email)).token;
    const viewerToken = (await login(viewer.email)).token;

    await step(
      "Hegel: 100 authenticated HTTP pages match independently sorted PostgreSQL rows",
      async () => {
        const rows = await db.orm.public.User.select(
          "id",
          "email",
          "username",
          "name",
          "role",
          "active",
          "createdAt",
          "updatedAt",
        ).all();
        // Independent oracle: no use of listUsers, orderBy, limit or offset.
        const allUsers = rows.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        assert(allUsers.length >= 4);
        await hegel.testAsync(async (tc) => {
          const limit = tc.draw(
            gs.integers({ minValue: 1, maxValue: 100 }),
            "limit",
          );
          const offset = tc.draw(
            gs.integers({
              minValue: 0,
              maxValue: Math.min(allUsers.length + 5, 1_000_000),
            }),
            "offset",
          );
          const result = await json(
            await request(
              `/api/users?limit=${limit}&offset=${offset}`,
              "GET",
              undefined,
              adminToken,
            ),
          );
          assertEquals(result, {
            users: allUsers.slice(offset, offset + limit),
            pagination: { limit, offset },
          });
        }, { testCases: 100, database: hegel.Database.disabled });
      },
    );

    await step(
      "real HTTP endpoints enforce viewer/editor/admin permissions and task ownership integrity",
      async () => {
        assertEquals(await json(await request("/api/health")), { ok: true });
        await json(await request("/api/users"), 401);
        for (const token of [viewerToken, editorToken]) {
          await json(await request("/api/users", "GET", undefined, token), 403);
          await json(
            await request(`/api/users/${admin.id}`, "GET", undefined, token),
            403,
          );
          await json(
            await request("/api/users", "POST", {
              email: fixtureEmail("forbidden"),
              password,
              role: "admin",
            }, token),
            403,
          );
        }
        for (const token of [viewerToken, editorToken, adminToken]) {
          await json(await request("/api/tasks", "GET", undefined, token));
          await json(await request("/api/me", "GET", undefined, token));
        }
        await json(
          await request(
            "/api/tasks",
            "POST",
            { title: "Forbidden" },
            viewerToken,
          ),
          403,
        );
        const { task } = await json<{ task: Task }>(
          await request("/api/tasks", "POST", {
            title: "Shared task",
            content: "Created by the editor",
          }, editorToken),
          201,
        );
        assertEquals(task.createdBy, editor.id);
        await json(
          await request(`/api/tasks/${task.id}`, "GET", undefined, viewerToken),
        );
        await json(
          await request(`/api/tasks/${task.id}`, "PATCH", {
            title: "Forbidden",
          }, viewerToken),
          403,
        );
        await json(
          await request(
            `/api/tasks/${task.id}`,
            "DELETE",
            undefined,
            viewerToken,
          ),
          403,
        );
        const changed = await json<{ task: Task }>(
          await request(`/api/tasks/${task.id}`, "PATCH", {
            title: "Edited by admin",
            content: null,
          }, adminToken),
        );
        assertEquals(changed.task.title, "Edited by admin");
        assertEquals(changed.task.content, null);
        assertEquals(changed.task.createdBy, editor.id);
        await json(
          await request(
            `/api/users/${editor.id}`,
            "DELETE",
            undefined,
            adminToken,
          ),
          409,
        );
        assert(await accountStore.findUserById(editor.id));
        await empty(
          await request(
            `/api/tasks/${task.id}`,
            "DELETE",
            undefined,
            editorToken,
          ),
        );
        await json(
          await request(`/api/tasks/${task.id}`, "GET", undefined, viewerToken),
          404,
        );
      },
    );

    await step(
      "registration normalizes email, denies privilege injection and stores real password hashes",
      async () => {
        const registeredEmail = fixtureEmail("registered");
        await json(
          await request("/api/register", "POST", {
            email: registeredEmail,
            password,
            role: "admin",
          }),
          400,
        );
        assertEquals(await accountStore.findUserByEmail(registeredEmail), null);
        const session = await json<Session>(
          await request("/api/register", "POST", {
            email: ` ${registeredEmail.toUpperCase()} `,
            password,
            name: "Registered user",
            username: "registered",
          }),
          201,
        );
        fixtureIds.add(session.user.id);
        assertEquals(session.user.role, "viewer");
        assertEquals(session.user.active, true);
        assertEquals(session.user.email, registeredEmail);
        const saved = await accountStore.findUserById(session.user.id);
        assert(saved?.passwordHash);
        assert(
          saved.passwordHash !== password && saved.passwordHash !== initialHash,
        );
        assertEquals(await verifyPassword(password, saved.passwordHash), true);
        await json(
          await request("/api/register", "POST", {
            email: registeredEmail.toUpperCase(),
            password,
          }),
          409,
        );
        assertEquals(
          (await login(` ${registeredEmail.toUpperCase()} `)).user.id,
          session.user.id,
        );
        await json(
          await request("/api/users", "GET", undefined, session.token),
          403,
        );
        const wrong = await json(
          await request("/api/login", "POST", {
            email: registeredEmail,
            password: "wrong password",
          }),
          401,
        );
        const missing = await json(
          await request("/api/login", "POST", {
            email: fixtureEmail("unknown"),
            password: "wrong password",
          }),
          401,
        );
        assertEquals(wrong, missing);
      },
    );

    await step(
      "self profile/password changes and logout revoke previously issued JWTs",
      async () => {
        const { user: changed } = await json<{ user: PublicUser }>(
          await request("/api/me", "PATCH", {
            name: "Updated viewer",
            username: null,
          }, viewerToken),
        );
        assertEquals(changed.name, "Updated viewer");
        assertEquals(changed.username, null);
        await json(
          await request("/api/me", "PATCH", { role: "admin" }, viewerToken),
          400,
        );
        await json(
          await request("/api/me/password", "PATCH", {
            currentPassword: "wrong password",
            password: nextPassword,
          }, viewerToken),
          401,
        );
        await json(await request("/api/me", "GET", undefined, viewerToken));
        await empty(
          await request("/api/me/password", "PATCH", {
            currentPassword: password,
            password: nextPassword,
          }, viewerToken),
        );
        await json(
          await request("/api/me", "GET", undefined, viewerToken),
          401,
        );
        await json(
          await request("/api/login", "POST", {
            email: viewer.email,
            password,
          }),
          401,
        );
        const fresh = await login(viewer.email, nextPassword);
        const before = await accountStore.findUserById(viewer.id);
        assert(before);
        await empty(
          await request("/api/logout", "POST", undefined, fresh.token),
        );
        await json(
          await request("/api/me", "GET", undefined, fresh.token),
          401,
        );
        assertEquals(
          (await accountStore.findUserById(viewer.id))?.tokenVersion,
          before.tokenVersion + 1,
        );
      },
    );

    await step(
      "role changes apply to the existing JWT and deactivation cannot resurrect old tokens",
      async () => {
        const session = await login(viewer.email, nextPassword);
        await json(
          await request(
            `/api/users/${viewer.id}`,
            "PATCH",
            { role: "editor" },
            adminToken,
          ),
        );
        const { task } = await json<{ task: Task }>(
          await request("/api/tasks", "POST", {
            title: "Promoted viewer task",
          }, session.token),
          201,
        );
        await json(
          await request(
            `/api/users/${viewer.id}`,
            "PATCH",
            { role: "viewer" },
            adminToken,
          ),
        );
        await json(
          await request(`/api/tasks/${task.id}`, "PATCH", {
            title: "Forbidden after demotion",
          }, session.token),
          403,
        );
        const { user: live } = await json<{ user: PublicUser }>(
          await request("/api/me", "GET", undefined, session.token),
        );
        assertEquals(live.role, "viewer");
        await empty(
          await request(
            `/api/tasks/${task.id}`,
            "DELETE",
            undefined,
            adminToken,
          ),
        );
        await json(
          await request(
            `/api/users/${viewer.id}`,
            "PATCH",
            { active: false },
            adminToken,
          ),
        );
        await json(
          await request("/api/me", "GET", undefined, session.token),
          401,
        );
        await json(
          await request("/api/login", "POST", {
            email: viewer.email,
            password: nextPassword,
          }),
          401,
        );
        await json(
          await request(
            `/api/users/${viewer.id}`,
            "PATCH",
            { active: true },
            adminToken,
          ),
        );
        await json(
          await request("/api/me", "GET", undefined, session.token),
          401,
        );
        await login(viewer.email, nextPassword);
      },
    );

    await step(
      "an admin provisions legacy credentials and manages users without exposing private fields",
      async () => {
        assertEquals(legacy.passwordHash, null);
        assertEquals(legacy.role, "viewer");
        await json(
          await request(
            "/api/me",
            "GET",
            undefined,
            await tokens.issue(legacy),
          ),
          401,
        );
        await json(
          await request("/api/login", "POST", { email: legacyEmail, password }),
          401,
        );
        await json(
          await request("/api/register", "POST", {
            email: legacyEmail,
            password,
          }),
          409,
        );
        // A credentialless legacy row cannot count as a usable active admin.
        await json(
          await request(
            `/api/users/${legacy.id}`,
            "PATCH",
            { role: "admin" },
            adminToken,
          ),
          409,
        );
        assertEquals(
          (await accountStore.findUserById(legacy.id))?.role,
          "viewer",
        );
        await json(
          await request(
            `/api/users/${legacy.id}`,
            "PATCH",
            { password },
            adminToken,
          ),
        );
        assertEquals((await login(legacyEmail)).user.id, legacy.id);
        const { user: created } = await json<{ user: PublicUser }>(
          await request("/api/users", "POST", {
            email: fixtureEmail("admin-created-editor"),
            password,
            role: "editor",
            name: "Created by admin",
          }, adminToken),
          201,
        );
        fixtureIds.add(created.id);
        assertEquals(created.role, "editor");
        const session = await login(created.email);
        await json(
          await request(
            `/api/users/${created.id}`,
            "GET",
            undefined,
            adminToken,
          ),
        );
        await empty(
          await request(
            `/api/users/${created.id}`,
            "DELETE",
            undefined,
            adminToken,
          ),
        );
        await json(
          await request("/api/me", "GET", undefined, session.token),
          401,
        );
        await json(
          await request(
            `/api/users/${created.id}`,
            "GET",
            undefined,
            adminToken,
          ),
          404,
        );
        await json(
          await request(
            `/api/users/${admin.id}`,
            "DELETE",
            undefined,
            adminToken,
          ),
          409,
        );
        await json(
          await request(
            `/api/users/${admin.id}`,
            "PATCH",
            { role: "viewer" },
            adminToken,
          ),
          409,
        );
        await json(
          await request(
            `/api/users/${admin.id}`,
            "PATCH",
            { active: false },
            adminToken,
          ),
          409,
        );
        assertEquals((await currentActiveAdmins()).length, 1);
      },
    );

    await step(
      "concurrent normalized registrations produce exactly one account and one conflict",
      async () => {
        const email = fixtureEmail("duplicate-race");
        const responses = await Promise.all([
          request("/api/register", "POST", { email, password }),
          request("/api/register", "POST", {
            email: ` ${email.toUpperCase()} `,
            password,
          }),
        ]);
        assertEquals(responses.map((response) => response.status).sort(), [
          201,
          409,
        ]);
        for (const response of responses) {
          if (response.status === 201) {
            const session = await json<Session>(response, 201);
            fixtureIds.add(session.user.id);
            assertEquals(session.user.email, email);
          } else {
            await json(response, 409);
          }
        }
        const rows = await db.orm.public.User.where({ email }).select("id")
          .all();
        assertEquals(rows.length, 1);
      },
    );

    await step(
      "concurrent password changes use compare-and-swap and token revocations cannot lose increments",
      async () => {
        const user = await accountStore.findUserById(editor.id);
        assert(user?.passwordHash);
        const hashes = await Promise.all([
          hashPassword(nextPassword),
          hashPassword("Another concurrent password 2026!"),
        ]);
        const results = await Promise.all(
          hashes.map((hash) =>
            accountStore.changePassword(editor.id, user.passwordHash!, hash)
          ),
        );
        assertEquals([...results].sort(), [false, true]);
        const changed = await accountStore.findUserById(editor.id);
        assert(changed);
        assertEquals(changed.passwordHash, hashes[results.indexOf(true)]);
        assertEquals(changed.tokenVersion, user.tokenVersion + 1);
        await json(
          await request("/api/me", "GET", undefined, editorToken),
          401,
        );
        await Promise.all(
          Array.from({ length: 3 }, () => accountStore.revokeTokens(editor.id)),
        );
        assertEquals(
          (await accountStore.findUserById(editor.id))?.tokenVersion,
          changed.tokenVersion + 3,
        );
      },
    );

    await step(
      "concurrent admin demotion, deactivation and deletion always retain an active admin",
      async () => {
        const second = await createFixture(
          "second-admin",
          "admin",
          initialHash,
        );
        for (const mode of ["demote", "deactivate", "delete"] as const) {
          assertEquals((await currentActiveAdmins()).length, 2);
          const results = await Promise.allSettled(
            [admin.id, second.id].map((id) =>
              mode === "delete"
                ? accountStore.deleteUser(id)
                : accountStore.updateUser(
                  id,
                  mode === "demote" ? { role: "viewer" } : { active: false },
                )
            ),
          );
          assertEquals(
            results.filter((result) => result.status === "fulfilled").length,
            1,
          );
          const rejected = results.find((result) =>
            result.status === "rejected"
          );
          assert(rejected?.status === "rejected");
          assert(rejected.reason instanceof AccountConflictError);
          assertEquals((await currentActiveAdmins()).length, 1);
          if (mode !== "delete") {
            for (const id of [admin.id, second.id]) {
              assert(
                await accountStore.updateUser(id, {
                  role: "admin",
                  active: true,
                }),
              );
            }
          }
        }
      },
    );
  } finally {
    await server?.shutdown();
    try {
      // Also find any fixture insert that succeeded before its HTTP response failed.
      const rows = await db.orm.public.User.select("id", "email").all();
      for (const row of rows) {
        if (fixtureEmails.has(row.email.trim().toLowerCase())) {
          fixtureIds.add(row.id);
        }
      }
      for (const id of fixtureIds) {
        await db.orm.public.Task.where({ createdBy: id }).deleteAndCount();
        // Bypass the application's final-admin guard only for this run's fixtures.
        await db.orm.public.User.where({ id }).delete();
      }
    } finally {
      await db.close();
    }
  }
});
