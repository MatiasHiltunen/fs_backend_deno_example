import {
  type Account,
  AccountConflictError,
  type AccountPatch,
  type AccountStore,
  type NewAccount,
  publicUser,
  type Role,
} from "../src/accounts.ts";
import { createHandler } from "../src/app.ts";
import type { UserListOptions } from "../src/pagination.ts";
import type { NewTask, Task, TaskPatch, TaskStore } from "../src/tasks.ts";

export const TEST_PASSWORD = "Long test password 2026!";
export const OTHER_PASSWORD = "Another test password 2026!";
const timestamp = "2026-01-01T00:00:00.000Z";

export function uuid(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

export function account(
  index: number,
  role: Role = "viewer",
  overrides: Partial<Account> = {},
): Account {
  return {
    id: uuid(index),
    email: `user${index}@example.test`,
    username: `user${index}`,
    name: `User ${index}`,
    role,
    active: true,
    passwordHash: `test-hash:${TEST_PASSWORD}`,
    tokenVersion: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

export class MemoryTasks implements TaskStore {
  readonly rows = new Map<string, Task>();
  readonly listCalls: UserListOptions[] = [];
  writes = 0;
  private nextId = 1000;

  listTasks(options: UserListOptions): Promise<readonly Task[]> {
    this.listCalls.push(options);
    return Promise.resolve(
      [...this.rows.values()].slice(
        options.offset,
        options.offset + options.limit,
      )
        .map((task) => ({ ...task })),
    );
  }

  findTaskById(id: string): Promise<Task | null> {
    const task = this.rows.get(id);
    return Promise.resolve(task ? { ...task } : null);
  }

  createTask(input: NewTask): Promise<Task> {
    this.writes++;
    const task = {
      ...input,
      id: uuid(this.nextId++),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.rows.set(task.id, task);
    return Promise.resolve({ ...task });
  }

  updateTask(id: string, patch: TaskPatch): Promise<Task | null> {
    this.writes++;
    const old = this.rows.get(id);
    if (!old) return Promise.resolve(null);
    const task = { ...old, ...patch };
    this.rows.set(id, task);
    return Promise.resolve({ ...task });
  }

  deleteTask(id: string): Promise<boolean> {
    this.writes++;
    return Promise.resolve(this.rows.delete(id));
  }
}

export class MemoryAccounts implements AccountStore {
  readonly rows = new Map<string, Account>();
  readonly listCalls: UserListOptions[] = [];
  readonly findByEmailCalls: string[] = [];
  writes = 0;
  private nextId = 100;

  constructor(initial: Account[] = [], private tasks = new MemoryTasks()) {
    for (const user of initial) this.rows.set(user.id, { ...user });
  }

  listUsers(options: UserListOptions) {
    this.listCalls.push(options);
    return Promise.resolve(
      [...this.rows.values()].slice(
        options.offset,
        options.offset + options.limit,
      )
        .map(publicUser),
    );
  }

  findUserById(id: string): Promise<Account | null> {
    const user = this.rows.get(id);
    return Promise.resolve(user ? { ...user } : null);
  }

  findUserByEmail(email: string): Promise<Account | null> {
    this.findByEmailCalls.push(email);
    const user = [...this.rows.values()].find((user) => user.email === email);
    return Promise.resolve(user ? { ...user } : null);
  }

  createUser(input: NewAccount): Promise<Account> {
    this.writes++;
    this.checkEmail(input.email);
    const user = account(this.nextId++, input.role, input);
    this.rows.set(user.id, user);
    return Promise.resolve({ ...user });
  }

  updateUser(id: string, patch: AccountPatch): Promise<Account | null> {
    this.writes++;
    const old = this.rows.get(id);
    if (!old) return Promise.resolve(null);
    if (patch.email !== undefined) this.checkEmail(patch.email, id);
    const user = { ...old, ...patch };
    if (user.role === "admin" && user.active && user.passwordHash === null) {
      throw new AccountConflictError(
        "Set a password before activating an administrator account.",
      );
    }
    this.checkLastAdmin(old, user);
    if (
      patch.passwordHash !== undefined ||
      (patch.active !== undefined && patch.active !== old.active)
    ) {
      user.tokenVersion++;
    }
    this.rows.set(id, user);
    return Promise.resolve({ ...user });
  }

  deleteUser(id: string): Promise<boolean> {
    this.writes++;
    const old = this.rows.get(id);
    if (!old) return Promise.resolve(false);
    this.checkLastAdmin(old);
    if ([...this.tasks.rows.values()].some((task) => task.createdBy === id)) {
      throw new AccountConflictError("User still owns tasks.");
    }
    return Promise.resolve(this.rows.delete(id));
  }

  changePassword(
    id: string,
    expectedHash: string,
    passwordHash: string,
  ): Promise<boolean> {
    this.writes++;
    const old = this.rows.get(id);
    if (!old || old.passwordHash !== expectedHash) {
      return Promise.resolve(false);
    }
    this.rows.set(id, {
      ...old,
      passwordHash,
      tokenVersion: old.tokenVersion + 1,
    });
    return Promise.resolve(true);
  }

  revokeTokens(id: string): Promise<void> {
    this.writes++;
    const user = this.rows.get(id);
    if (user) user.tokenVersion++;
    return Promise.resolve();
  }

  private checkEmail(email: string, exceptId?: string) {
    if (
      [...this.rows.values()].some((user) =>
        user.id !== exceptId && user.email === email
      )
    ) throw new AccountConflictError("Email is already in use.");
  }

  private checkLastAdmin(old: Account, next?: Account) {
    if (
      old.role === "admin" && old.active &&
      (!next || next.role !== "admin" || !next.active) &&
      ![...this.rows.values()].some((user) =>
        user.id !== old.id && user.role === "admin" && user.active
      )
    ) throw new AccountConflictError("The last active admin must be retained.");
  }
}

/** Fake cryptography keeps HTTP tests focused; production crypto has its own tests. */
export function fakeTokens() {
  const issued = new Map<string, { sub: string; version: number }>();
  return {
    expiresIn: 3600,
    issued,
    issue(user: { id: string; tokenVersion: number }): Promise<string> {
      const token = `test-token-${issued.size + 1}`;
      issued.set(token, { sub: user.id, version: user.tokenVersion });
      return Promise.resolve(token);
    },
    verify(token: string): Promise<{ sub: string; version: number }> {
      const claims = issued.get(token);
      return claims
        ? Promise.resolve({ ...claims })
        : Promise.reject(new Error("Invalid token."));
    },
  };
}

export function fixture(
  initial: Account[] = [account(1, "admin"), account(2, "editor"), account(3)],
  allowAuthAttempt: (address: string) => boolean = () => true,
) {
  const tasks = new MemoryTasks();
  const accounts = new MemoryAccounts(initial, tasks);
  const tokens = fakeTokens();
  const hashCalls: string[] = [];
  const verifyCalls: Array<[string, string | null]> = [];
  const handler = createHandler({
    accounts,
    tasks,
    tokens,
    allowAuthAttempt,
    passwords: {
      hash(password: string): Promise<string> {
        hashCalls.push(password);
        return Promise.resolve(`test-hash:${password}`);
      },
      verify(password: string, hash: string | null): Promise<boolean> {
        verifyCalls.push([password, hash]);
        return Promise.resolve(hash === `test-hash:${password}`);
      },
    },
  });

  function request(
    path: string,
    method = "GET",
    body?: unknown,
    token?: string,
    address = "local",
  ): Promise<Response> {
    return handler(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      address,
    );
  }

  async function tokenFor(index: number): Promise<string> {
    const user = await accounts.findUserById(uuid(index));
    if (!user) throw new Error("Fixture user not found.");
    return tokens.issue(user);
  }

  return {
    accounts,
    tasks,
    tokens,
    handler,
    request,
    tokenFor,
    hashCalls,
    verifyCalls,
  };
}
