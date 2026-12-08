import type { PostgresTransactionContext } from "@prisma/orm-postgres/runtime";
import {
  type Account,
  AccountConflictError,
  type AccountPatch,
  type AccountStore,
  isRole,
  type NewAccount,
  type PublicUser,
  publicUser,
} from "../accounts.ts";
import { DEFAULT_USER_LIMIT, type UserListOptions } from "../pagination.ts";
import { db } from "./db.ts";
import type { Contract } from "./generated/contract.d.ts";

export { db };

type Transaction = PostgresTransactionContext<Contract>;
type StoredPublicUser = Omit<PublicUser, "createdAt" | "updatedAt" | "role"> & {
  role: string;
  createdAt: Date;
  updatedAt: Date;
};
type StoredAccount = StoredPublicUser & {
  passwordHash: string | null;
  tokenVersion: number;
};

function toPublicUser(row: StoredPublicUser): PublicUser {
  if (!isRole(row.role)) throw new Error("Invalid stored account role.");
  return publicUser({
    ...row,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function toAccount(row: StoredAccount): Account {
  return {
    ...toPublicUser(row),
    passwordHash: row.passwordHash,
    tokenVersion: row.tokenVersion,
  };
}

function hasSqlState(error: unknown, state: string): boolean {
  return error instanceof Error && "sqlState" in error &&
    error.sqlState === state;
}

/**
 * One database transaction lock serializes account mutations across processes.
 * The last-admin check and version increments must see preceding commits, so
 * take this lock before reading any account state (Postgres READ COMMITTED).
 */
function mutateAccounts<T>(
  operation: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(
      tx.raw.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(611226, 1)`
        .returnsRow({ locked: "pg/int4@1" }).build(),
    );
    return await operation(tx);
  }).catch((error: unknown) => {
    if (hasSqlState(error, "23505")) {
      throw new AccountConflictError("Email is already in use.");
    }
    if (hasSqlState(error, "23503") || hasSqlState(error, "23001")) {
      throw new AccountConflictError(
        "Delete this user's tasks before deleting the account, or deactivate it instead.",
      );
    }
    throw error;
  });
}

async function keepAnActiveAdmin(tx: Transaction, target: StoredAccount) {
  if (target.role !== "admin" || !target.active) return;
  const admins = await tx.orm.public.User
    .where({ role: "admin", active: true })
    .where((user) => user.passwordHash.isNotNull())
    .select("id").limit(2).all();
  if (admins.length <= 1) {
    throw new AccountConflictError("The last active admin cannot be removed.");
  }
}

export async function listUsers(
  { limit, offset }: UserListOptions = { limit: DEFAULT_USER_LIMIT, offset: 0 },
): Promise<PublicUser[]> {
  const users = await db.orm.public.User
    .orderBy((user) => user.id.asc())
    .select(
      "id",
      "email",
      "username",
      "name",
      "role",
      "active",
      "createdAt",
      "updatedAt",
    )
    .limit(limit).offset(offset).all();
  return users.map(toPublicUser);
}

export async function findUserById(id: string): Promise<Account | null> {
  const row = await db.orm.public.User.where({ id }).first();
  return row ? toAccount(row) : null;
}

export async function findUserByEmail(email: string): Promise<Account | null> {
  const normalized = email.trim().toLowerCase();
  // Match the normalized unique index, including legacy mixed-case addresses.
  const row = await db.orm.public.User.where((user, { fns }) =>
    fns.raw`lower(btrim(${user.email})) = ${normalized}`.returns("pg/bool@1")
  ).first();
  return row ? toAccount(row) : null;
}

export function createUser(input: NewAccount): Promise<Account> {
  return mutateAccounts(async (tx) => {
    if (input.role === "admin" && !input.passwordHash) {
      throw new AccountConflictError(
        "Set a password before activating an administrator account.",
      );
    }
    const row = await tx.orm.public.User.create({
      ...input,
      email: input.email.trim().toLowerCase(),
      active: true,
      tokenVersion: 0,
    });
    return toAccount(row);
  });
}

export function updateUser(
  id: string,
  patch: AccountPatch,
): Promise<Account | null> {
  return mutateAccounts(async (tx) => {
    const target = await tx.orm.public.User.where({ id }).forUpdate().first();
    if (!target) return null;
    if (
      (patch.role ?? target.role) === "admin" &&
      (patch.active ?? target.active) &&
      !(patch.passwordHash ?? target.passwordHash)
    ) {
      throw new AccountConflictError(
        "Set a password before activating an administrator account.",
      );
    }
    if (
      (patch.role !== undefined && patch.role !== "admin") ||
      patch.active === false
    ) {
      await keepAnActiveAdmin(tx, target);
    }
    const revoke = patch.passwordHash !== undefined ||
      (patch.active !== undefined && patch.active !== target.active);
    const row = await tx.orm.public.User.where({ id }).update({
      ...patch,
      ...(patch.email === undefined ? {} : {
        email: patch.email.trim().toLowerCase(),
      }),
      ...(revoke ? { tokenVersion: target.tokenVersion + 1 } : {}),
    });
    return row ? toAccount(row) : null;
  });
}

export function deleteUser(id: string): Promise<boolean> {
  return mutateAccounts(async (tx) => {
    const target = await tx.orm.public.User.where({ id }).forUpdate().first();
    if (!target) return false;
    await keepAnActiveAdmin(tx, target);
    // The RESTRICT foreign key also covers a concurrent task creation.
    return await tx.orm.public.User.where({ id }).delete() !== null;
  });
}

export function changePassword(
  id: string,
  expectedHash: string,
  passwordHash: string,
): Promise<boolean> {
  return mutateAccounts(async (tx) => {
    const target = await tx.orm.public.User.where({ id }).forUpdate().first();
    if (!target?.active || target.passwordHash !== expectedHash) return false;
    const updated = await tx.orm.public.User.where({ id }).update({
      passwordHash,
      tokenVersion: target.tokenVersion + 1,
    });
    return updated !== null;
  });
}

export function revokeTokens(id: string): Promise<void> {
  return mutateAccounts(async (tx) => {
    const target = await tx.orm.public.User.where({ id }).forUpdate().first();
    if (!target) return;
    await tx.orm.public.User.where({ id }).update({
      tokenVersion: target.tokenVersion + 1,
    });
  });
}

export const accountStore: AccountStore = {
  listUsers,
  findUserById,
  findUserByEmail,
  createUser,
  updateUser,
  deleteUser,
  changePassword,
  revokeTokens,
};

export type StarterUser = Awaited<ReturnType<typeof listUsers>>[number];
