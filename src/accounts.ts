import type { UserListOptions } from "./pagination.ts";

export const ROLES = ["viewer", "editor", "admin"] as const;
export type Role = typeof ROLES[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && ROLES.some((role) => role === value);
}

export interface PublicUser {
  id: string;
  email: string;
  username: string | null;
  name: string | null;
  role: Role;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Account extends PublicUser {
  // Legacy users have no credentials until an administrator sets a password.
  passwordHash: string | null;
  tokenVersion: number;
}

export interface NewAccount {
  email: string;
  username: string | null;
  name: string | null;
  passwordHash: string;
  role: Role;
}

export interface AccountPatch {
  email?: string;
  username?: string | null;
  name?: string | null;
  passwordHash?: string;
  role?: Role;
  active?: boolean;
}

/** Persistence owns atomic uniqueness, token revocation and last-admin checks. */
export interface AccountStore {
  listUsers(options: UserListOptions): Promise<readonly PublicUser[]>;
  findUserById(id: string): Promise<Account | null>;
  findUserByEmail(email: string): Promise<Account | null>;
  createUser(input: NewAccount): Promise<Account>;
  updateUser(id: string, patch: AccountPatch): Promise<Account | null>;
  deleteUser(id: string): Promise<boolean>;
  changePassword(
    id: string,
    expectedHash: string,
    passwordHash: string,
  ): Promise<boolean>;
  revokeTokens(id: string): Promise<void>;
}

export class AccountConflictError extends Error {}

/** Explicit projection also protects responses from future private fields. */
export function publicUser(user: PublicUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    name: user.name,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
