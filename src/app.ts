import {
  type Account,
  AccountConflictError,
  type AccountPatch,
  type AccountStore,
  isRole,
  publicUser,
} from "./accounts.ts";
import {
  type AuthTokens,
  createAuthLimiter,
  hashPassword,
  verifyPassword,
} from "./auth.ts";
import {
  boolean,
  email,
  HttpError,
  nullableText,
  password,
  readBody,
  requireValue,
  role,
  text,
} from "./http.ts";
import { parsePagination } from "./pagination.ts";
import type { TaskPatch, TaskStore } from "./tasks.ts";

export interface HandlerDependencies {
  accounts: AccountStore;
  tasks: TaskStore;
  tokens: AuthTokens;
  allowAuthAttempt?: (address: string) => boolean;
  passwords?: {
    hash: typeof hashPassword;
    verify: typeof verifyPassword;
  };
}

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const userPath = new RegExp(`^/api/users/(${uuid})$`, "i");
const taskPath = new RegExp(`^/api/tasks/(${uuid})$`, "i");
const methods: Record<string, readonly string[]> = {
  "/": ["GET"],
  "/api/health": ["GET"],
  "/api/register": ["POST"],
  "/api/login": ["POST"],
  "/api/logout": ["POST"],
  "/api/me": ["GET", "PATCH"],
  "/api/me/password": ["PATCH"],
  "/api/users": ["GET", "POST"],
  "/api/tasks": ["GET", "POST"],
};

export function createHandler({
  accounts,
  tasks,
  tokens,
  allowAuthAttempt = createAuthLimiter(),
  passwords = { hash: hashPassword, verify: verifyPassword },
}: HandlerDependencies) {
  const json = (body: unknown, status = 200) => Response.json(body, { status });

  function limitAuth(address: string) {
    requireValue(
      allowAuthAttempt(address),
      429,
      "Too many attempts. Try again later.",
    );
  }

  async function currentUser(request: Request): Promise<Account> {
    const bearer = request.headers.get("authorization")?.match(
      /^Bearer (\S+)$/i,
    )?.[1];
    requireValue(bearer, 401, "Authentication required.");
    let claims;
    try {
      claims = await tokens.verify(bearer);
    } catch {
      throw new HttpError(401, "Invalid or expired token.");
    }
    const user = await accounts.findUserById(claims.sub);
    requireValue(
      user?.active && user.passwordHash && isRole(user.role) &&
        user.tokenVersion === claims.version,
      401,
      "Invalid or expired token.",
    );
    return user;
  }

  async function signIn(user: Account, status = 200): Promise<Response> {
    return json({
      token: await tokens.issue(user),
      tokenType: "Bearer",
      expiresIn: tokens.expiresIn,
      user: publicUser(user),
    }, status);
  }

  function pagination(url: URL) {
    try {
      return parsePagination(url.searchParams);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new HttpError(400, error.message);
    }
  }

  async function handle(request: Request, address: string): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const userId = userPath.exec(path)?.[1].toLowerCase();
    const taskId = taskPath.exec(path)?.[1].toLowerCase();
    const allowed = Object.hasOwn(methods, path)
      ? methods[path]
      : userId || taskId
      ? ["GET", "PATCH", "DELETE"]
      : undefined;
    requireValue(allowed, 404, "Not found.");
    if (!allowed.includes(method)) {
      return Response.json({ error: "Method not allowed." }, {
        status: 405,
        headers: { Allow: allowed.join(", ") },
      });
    }
    if (path === "/api/health") return json({ ok: true });

    if (path === "/api/register") {
      limitAuth(address);
      const body = await readBody(request, [
        "email",
        "password",
        "name",
        "username",
      ]);
      const input = {
        email: email(body.email),
        password: password(body.password),
        name: body.name === undefined
          ? null
          : nullableText(body.name, "Name", 80),
        username: body.username === undefined
          ? null
          : nullableText(body.username, "Username", 50),
      };
      const user = await accounts.createUser({
        email: input.email,
        name: input.name,
        username: input.username,
        passwordHash: await passwords.hash(input.password),
        role: "viewer",
      });
      return await signIn(user, 201);
    }
    if (path === "/api/login") {
      limitAuth(address);
      const body = await readBody(request, ["email", "password"]);
      const loginEmail = email(body.email);
      requireValue(
        typeof body.password === "string" && body.password.length > 0 &&
          body.password.length <= 128,
        400,
        "A password of at most 128 characters is required.",
      );
      const user = await accounts.findUserByEmail(loginEmail);
      const valid = await passwords.verify(
        body.password,
        user?.passwordHash ?? null,
      );
      requireValue(
        user?.active && isRole(user.role) && valid,
        401,
        "Invalid email or password.",
      );
      return await signIn(user);
    }

    const user = await currentUser(request);
    if (path === "/api/logout") {
      await accounts.revokeTokens(user.id);
      return new Response(null, { status: 204 });
    }
    if (path === "/api/me") {
      if (method === "GET") return json({ user: publicUser(user) });
      const body = await readBody(request, ["name", "username"]);
      requireValue(
        Object.keys(body).length > 0,
        400,
        "Provide at least one field.",
      );
      const patch: AccountPatch = {};
      if (body.name !== undefined) {
        patch.name = nullableText(body.name, "Name", 80);
      }
      if (body.username !== undefined) {
        patch.username = nullableText(body.username, "Username", 50);
      }
      const updated = await accounts.updateUser(user.id, patch);
      requireValue(updated, 401, "Invalid or expired token.");
      return json({ user: publicUser(updated) });
    }
    if (path === "/api/me/password") {
      limitAuth(address);
      const body = await readBody(request, ["currentPassword", "password"]);
      const nextPassword = password(body.password);
      requireValue(
        typeof body.currentPassword === "string" &&
          body.currentPassword.length > 0 &&
          body.currentPassword.length <= 128,
        400,
        "Current password is required.",
      );
      requireValue(
        await passwords.verify(body.currentPassword, user.passwordHash),
        401,
        "Invalid current password.",
      );
      const changed = await accounts.changePassword(
        user.id,
        user.passwordHash!,
        await passwords.hash(nextPassword),
      );
      requireValue(
        changed,
        409,
        "Account changed. Sign in again before retrying.",
      );
      return new Response(null, { status: 204 });
    }

    if (path === "/" || path === "/api/users" || userId) {
      requireValue(user.role === "admin", 403, "Administrator role required.");
      if (!userId && method === "GET") {
        const options = pagination(url);
        const users = await accounts.listUsers(options);
        return json({ users: users.map(publicUser), pagination: options });
      }
      if (path === "/api/users" && method === "POST") {
        const body = await readBody(request, [
          "email",
          "password",
          "name",
          "username",
          "role",
        ]);
        const input = {
          email: email(body.email),
          name: body.name === undefined
            ? null
            : nullableText(body.name, "Name", 80),
          username: body.username === undefined
            ? null
            : nullableText(body.username, "Username", 50),
          role: body.role === undefined ? "viewer" as const : role(body.role),
          password: password(body.password),
        };
        const created = await accounts.createUser({
          email: input.email,
          name: input.name,
          username: input.username,
          role: input.role,
          passwordHash: await passwords.hash(input.password),
        });
        return json({ user: publicUser(created) }, 201);
      }
      if (userId && method === "GET") {
        const target = await accounts.findUserById(userId);
        requireValue(target, 404, "User not found.");
        return json({ user: publicUser(target) });
      }
      if (userId && method === "DELETE") {
        requireValue(
          userId !== user.id,
          409,
          "You cannot delete your own account.",
        );
        requireValue(await accounts.deleteUser(userId), 404, "User not found.");
        return new Response(null, { status: 204 });
      }
      if (userId && method === "PATCH") {
        const body = await readBody(request, [
          "email",
          "name",
          "username",
          "role",
          "active",
          "password",
        ]);
        requireValue(
          Object.keys(body).length > 0,
          400,
          "Provide at least one field.",
        );
        const patch: AccountPatch = {};
        if (body.email !== undefined) patch.email = email(body.email);
        if (body.name !== undefined) {
          patch.name = nullableText(body.name, "Name", 80);
        }
        if (body.username !== undefined) {
          patch.username = nullableText(body.username, "Username", 50);
        }
        if (body.role !== undefined) patch.role = role(body.role);
        if (body.active !== undefined) {
          patch.active = boolean(body.active, "Active");
        }
        if (body.password !== undefined) {
          patch.passwordHash = await passwords.hash(password(body.password));
        }
        const target = await accounts.updateUser(userId, patch);
        requireValue(target, 404, "User not found.");
        return json({ user: publicUser(target) });
      }
    }

    if (path === "/api/tasks" || taskId) {
      if (method !== "GET") {
        requireValue(
          user.role === "editor" || user.role === "admin",
          403,
          "Editor or administrator role required.",
        );
      }
      if (path === "/api/tasks" && method === "GET") {
        const options = pagination(url);
        return json({
          tasks: await tasks.listTasks(options),
          pagination: options,
        });
      }
      if (path === "/api/tasks" && method === "POST") {
        const body = await readBody(request, ["title", "content"]);
        const task = await tasks.createTask({
          title: text(body.title, "Title", 200),
          content: body.content === undefined || body.content === null
            ? null
            : text(body.content, "Content", 8000),
          createdBy: user.id,
        });
        return json({ task }, 201);
      }
      if (taskId && method === "GET") {
        const task = await tasks.findTaskById(taskId);
        requireValue(task, 404, "Task not found.");
        return json({ task });
      }
      if (taskId && method === "DELETE") {
        requireValue(await tasks.deleteTask(taskId), 404, "Task not found.");
        return new Response(null, { status: 204 });
      }
      if (taskId && method === "PATCH") {
        const body = await readBody(request, ["title", "content"]);
        requireValue(
          Object.keys(body).length > 0,
          400,
          "Provide at least one field.",
        );
        const patch: TaskPatch = {};
        if (body.title !== undefined) {
          patch.title = text(body.title, "Title", 200);
        }
        if (body.content !== undefined) {
          patch.content = nullableText(body.content, "Content", 8000);
        }
        const task = await tasks.updateTask(taskId, patch);
        requireValue(task, 404, "Task not found.");
        return json({ task });
      }
    }
    throw new HttpError(404, "Not found.");
  }

  return async (request: Request, address = "local"): Promise<Response> => {
    let response: Response;
    try {
      response = await handle(request, address);
    } catch (error) {
      if (error instanceof HttpError) {
        response = json({ error: error.message }, error.status);
      } else if (error instanceof AccountConflictError) {
        response = json({ error: error.message }, 409);
      } else {
        response = json({ error: "Could not complete request." }, 500);
      }
    }
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Content-Type-Options", "nosniff");
    if (response.status === 401) {
      response.headers.set("WWW-Authenticate", "Bearer");
    }
    if (response.status === 429) response.headers.set("Retry-After", "900");
    return response;
  };
}
