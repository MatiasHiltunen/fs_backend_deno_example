import { hashPassword } from "../auth.ts";
import type { NewAccount } from "../accounts.ts";

/** Explicit administrator setup. Never assign a role or password to existing users. */
export function adminFromEnv(env: Record<string, string | undefined>) {
  const email = env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = env.ADMIN_PASSWORD;
  const name = env.ADMIN_NAME?.trim() || null;
  if (
    !email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new Error("ADMIN_EMAIL must be a valid email address.");
  }
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error("ADMIN_PASSWORD must contain 12–128 characters.");
  }
  if (name !== null && name.length > 80) {
    throw new Error("ADMIN_NAME must contain at most 80 characters.");
  }
  return { email, password, name };
}

if (import.meta.main) {
  const { email, password, name } = adminFromEnv(Deno.env.toObject());
  const { accountStore, db } = await import("./users.ts");
  try {
    const input: NewAccount = {
      email,
      name,
      username: null,
      passwordHash: await hashPassword(password),
      role: "admin",
    };
    const user = await accountStore.createUser(input);
    console.log(`Administrator created: ${user.email}`);
  } finally {
    await db.close();
  }
}
