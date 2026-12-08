import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";

import type { Contract } from "./generated/contract.d.ts";
import contractJson from "./generated/contract.json" with { type: "json" };
import { databaseUrlFromEnv } from "./config.ts";

export const contract = contractFromJson<Contract>(contractJson);

// Account mutation locks require a fresh snapshot after waiting for the lock.
// Set the session default before Prisma performs its transaction preflight.
const databaseUrl = new URL(databaseUrlFromEnv(Deno.env.toObject()));
databaseUrl.searchParams.set(
  "options",
  "-c default_transaction_isolation=read\\ committed",
);

export const db = postgres({
  contract,
  url: databaseUrl.href,
});
