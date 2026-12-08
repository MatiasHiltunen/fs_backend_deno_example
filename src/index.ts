import { createHandler } from "./app.ts";
import { createAuthTokens } from "./auth.ts";

if (import.meta.main) {
  const port = Number(Deno.env.get("PORT") ?? 8000);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  const tokens = createAuthTokens(Deno.env.get("JWT_SECRET") ?? "");
  const { accountStore } = await import("./prisma/users.ts");
  const { taskStore } = await import("./prisma/tasks.ts");
  const handler = createHandler({
    accounts: accountStore,
    tasks: taskStore,
    tokens,
  });
  Deno.serve(
    { port, hostname: "0.0.0.0" },
    (request, info) => handler(request, info.remoteAddr.hostname),
  );
}
