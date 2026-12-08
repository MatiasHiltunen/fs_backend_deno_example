import { strict as assert } from "node:assert";
import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { publicUser } from "./accounts.ts";
import {
  MAX_USER_LIMIT,
  MAX_USER_OFFSET,
  type UserListOptions,
} from "./pagination.ts";
import {
  account,
  fixture,
  OTHER_PASSWORD,
  TEST_PASSWORD,
  uuid,
} from "../tests/helpers.ts";

const propertySettings = { testCases: 100, database: hegel.Database.disabled };

async function status(response: Response, expected: number): Promise<void> {
  assert.equal(response.status, expected, await response.text());
}

function safeUser(user: Record<string, unknown>) {
  assert.equal("password" in user, false);
  assert.equal("passwordHash" in user, false);
  assert.equal("tokenVersion" in user, false);
}

Deno.test("Hegel: sivutus ja käyttäjät välittyvät muuttumattomina ylläpitäjälle", async () => {
  await hegel.testAsync(async (tc) => {
    const limit = tc.draw(
      gs.integers({ minValue: 1, maxValue: MAX_USER_LIMIT }),
    );
    const offset = tc.draw(
      gs.integers({ minValue: 0, maxValue: MAX_USER_OFFSET }),
    );
    const users = tc.draw(
      gs.arrays(gs.text({ maxSize: 30 }), { maxSize: limit }),
      "names",
    )
      .map((name, index) => account(index + 10, "viewer", { name }));
    const f = fixture();
    const calls: UserListOptions[] = [];
    f.accounts.listUsers = (options) => {
      calls.push(options);
      return Promise.resolve(users.map(publicUser));
    };
    const query = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    const response = await f.request(
      `/api/users?${query}`,
      "GET",
      undefined,
      await f.tokenFor(1),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(calls, [{ limit, offset }]);
    assert.deepEqual(await response.json(), {
      users: users.map(publicUser),
      pagination: { limit, offset },
    });
  }, propertySettings);
});

Deno.test("Hegel: virheellinen sivutus ei kutsu listakyselyä", async () => {
  await hegel.testAsync(async (tc) => {
    const parameter = tc.draw(gs.sampledFrom(["limit", "offset"]));
    const invalidValue = tc.draw(gs.oneOf(
      gs.integers({ minValue: -1_000_000, maxValue: -1 }).map(String),
      gs.integers({
        minValue: MAX_USER_OFFSET + 1,
        maxValue: Number.MAX_SAFE_INTEGER,
      }).map(String),
      gs.text({ maxSize: 30 }).map((suffix) => `1x${suffix}`),
    ));
    const f = fixture();
    const query = new URLSearchParams({ [parameter]: invalidValue });
    const response = await f.request(
      `/api/users?${query}`,
      "GET",
      undefined,
      await f.tokenFor(1),
    );
    assert.equal(response.status, 400);
    assert.equal(f.accounts.listCalls.length, 0);
    assert.equal(typeof (await response.json()).error, "string");
  }, propertySettings);
});

Deno.test("Hegel: toistuva sivutusparametri hylätään myös arvojen ollessa samoja", async () => {
  await hegel.testAsync(async (tc) => {
    const parameter = tc.draw(gs.sampledFrom(["limit", "offset"]));
    const first = tc.draw(
      gs.integers({ minValue: 1, maxValue: MAX_USER_LIMIT }),
    );
    const second = tc.draw(
      gs.integers({ minValue: 1, maxValue: MAX_USER_LIMIT }),
    );
    const f = fixture();
    const query = new URLSearchParams([[parameter, String(first)], [
      parameter,
      String(second),
    ]]);
    await status(
      await f.request(
        `/api/users?${query}`,
        "GET",
        undefined,
        await f.tokenFor(1),
      ),
      400,
    );
    assert.equal(f.accounts.listCalls.length, 0);
  }, propertySettings);
});

Deno.test("käyttäjälistan oletusarvot toimivat myös suojatussa juuripolussa", async () => {
  for (const path of ["/", "/api/users"]) {
    const f = fixture();
    await status(await f.request(path), 401);
    const response = await f.request(
      path,
      "GET",
      undefined,
      await f.tokenFor(1),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(f.accounts.listCalls, [{ limit: 10, offset: 0 }]);
    const body = await response.json();
    assert.deepEqual(body.pagination, { limit: 10, offset: 0 });
    assert.equal(body.users.length, 3);
    body.users.forEach(safeUser);
  }
});

Deno.test("sivutuksen raja-arvot ja virheelliset numeromuodot tarkistetaan", async () => {
  const f = fixture();
  const token = await f.tokenFor(1);
  for (
    const [parameter, value] of [
      ["limit", "0"],
      ["limit", "101"],
      ["offset", "1000001"],
      ...["", "1.5", "1e2", "0x10", " 2", "+2", "02", "NaN", "Infinity"]
        .flatMap((value) => [["limit", value], ["offset", value]]),
    ]
  ) {
    const query = new URLSearchParams({ [parameter]: value });
    await status(
      await f.request(`/api/users?${query}`, "GET", undefined, token),
      400,
    );
  }
  assert.equal(f.accounts.listCalls.length, 0);
  await status(
    await f.request("/api/users?limit=1&offset=0", "GET", undefined, token),
    200,
  );
  await status(
    await f.request(
      `/api/users?limit=${MAX_USER_LIMIT}&offset=${MAX_USER_OFFSET}`,
      "GET",
      undefined,
      token,
    ),
    200,
  );
});

Deno.test("tuntematon polku ja väärä HTTP-metodi eivät kutsu tietokantaa", async () => {
  const f = fixture();
  await status(await f.request("/missing"), 404);
  for (const method of ["PUT", "DELETE", "HEAD"]) {
    const response = await f.request("/api/users", method);
    assert.equal(response.status, 405);
    assert.match(response.headers.get("allow") ?? "", /GET/);
    assert.match(response.headers.get("allow") ?? "", /POST/);
    await response.body?.cancel();
  }
  assert.equal(f.accounts.listCalls.length, 0);
  assert.equal(f.accounts.writes, 0);
  const health = await f.request("/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
});

Deno.test("tietokantavirheen yksityiskohdat eivät päädy HTTP-vastaukseen", async () => {
  const f = fixture();
  f.accounts.listUsers = () =>
    Promise.reject(new Error("postgres://user:secret-password@db/private"));
  const response = await f.request(
    "/api/users",
    "GET",
    undefined,
    await f.tokenFor(1),
  );
  assert.equal(response.status, 500);
  const body = await response.text();
  assert.doesNotMatch(body, /postgres|secret-password|private/);
  assert.equal(typeof JSON.parse(body).error, "string");
});

Deno.test("Hegel: viewer ja editor eivät saa hallita käyttäjiä millään tunnisteella", async () => {
  await hegel.testAsync(async (tc) => {
    const role = tc.draw(gs.sampledFrom(["viewer", "editor"] as const));
    const index = tc.draw(gs.integers({ minValue: 1, maxValue: 1_000_000 }));
    const f = fixture([account(1, role)]);
    const token = await f.tokenFor(1);
    for (
      const [path, method, body] of [
        ["/", "GET", undefined],
        ["/api/users", "GET", undefined],
        ["/api/users", "POST", {
          email: "admin@example.test",
          password: TEST_PASSWORD,
          role: "admin",
        }],
        [`/api/users/${uuid(index)}`, "GET", undefined],
        [`/api/users/${uuid(index)}`, "PATCH", { role: "admin", active: true }],
        [`/api/users/${uuid(index)}`, "DELETE", undefined],
      ] as const
    ) await status(await f.request(path, method, body, token), 403);
    assert.equal(f.accounts.writes, 0);
    assert.equal(f.accounts.listCalls.length, 0);
  }, propertySettings);
});

Deno.test("rekisteröinti normalisoi sähköpostin ja palauttaa vain julkisen viewer-tilin", async () => {
  const f = fixture();
  const response = await f.request("/api/register", "POST", {
    email: "  NEW@Example.Test  ",
    password: TEST_PASSWORD,
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.tokenType, "Bearer");
  assert.equal(body.expiresIn, f.tokens.expiresIn);
  assert.equal(typeof body.token, "string");
  assert.equal(body.user.role, "viewer");
  assert.equal(body.user.email, "new@example.test");
  assert.equal(body.user.active, true);
  safeUser(body.user);
  assert.equal(
    (await f.accounts.findUserById(body.user.id))?.passwordHash,
    `test-hash:${TEST_PASSWORD}`,
  );
  assert.deepEqual(
    (await (await f.request("/api/me", "GET", undefined, body.token)).json())
      .user,
    body.user,
  );
  await status(
    await f.request("/api/users", "GET", undefined, body.token),
    403,
  );
  await status(
    await f.request("/api/register", "POST", {
      email: "NEW@example.test",
      password: TEST_PASSWORD,
    }),
    409,
  );
});

Deno.test("rekisteröinti estää oikeuksien lisäämisen ja virheelliset tunnustiedot", async () => {
  const f = fixture();
  const base = { email: "new@example.test", password: TEST_PASSWORD };
  for (
    const extra of [
      { role: "admin" },
      { active: true },
      { passwordHash: "x" },
      { tokenVersion: 0 },
    ]
  ) {
    await status(
      await f.request("/api/register", "POST", { ...base, ...extra }),
      400,
    );
  }
  for (
    const body of [
      { ...base, email: "invalid" },
      { ...base, email: 123 },
      { ...base, password: "too short" },
      { ...base, password: "x".repeat(129) },
      { ...base, password: null },
      { email: base.email },
      { ...base, name: 123 },
      { ...base, username: false },
    ]
  ) await status(await f.request("/api/register", "POST", body), 400);
  assert.equal(f.accounts.writes, 0);
  assert.equal(f.hashCalls.length, 0);
});

Deno.test("kirjautuminen käyttää yhtenäistä virhettä tuntemattomalle, väärälle ja suljetulle tilille", async () => {
  const f = fixture([
    account(1),
    account(2, "viewer", { active: false }),
    account(3, "viewer", { passwordHash: null }),
  ]);
  const errors = [];
  for (
    const [email, password] of [
      ["unknown@example.test", TEST_PASSWORD],
      ["user1@example.test", OTHER_PASSWORD],
      ["user2@example.test", TEST_PASSWORD],
      ["user3@example.test", TEST_PASSWORD],
    ]
  ) {
    const response = await f.request("/api/login", "POST", { email, password });
    assert.equal(response.status, 401);
    errors.push(await response.json());
  }
  for (const error of errors) assert.deepEqual(error, errors[0]);
  assert.equal(f.verifyCalls.length, 4);
  assert.equal(f.verifyCalls[0][1], null);
  const login = await f.request("/api/login", "POST", {
    email: "USER1@EXAMPLE.TEST",
    password: TEST_PASSWORD,
  });
  assert.equal(login.status, 200);
  const body = await login.json();
  safeUser(body.user);
  assert.equal(body.tokenType, "Bearer");
  assert.equal(body.expiresIn, 3600);
  await status(await f.request("/api/me", "GET", undefined, body.token), 200);
});

Deno.test("suojatut reitit vaativat kelvollisen Bearer-tunnisteen", async () => {
  const f = fixture();
  const token = await f.tokenFor(3);
  for (
    const authorization of [
      "",
      "Basic abc",
      "Bearer",
      "Bearer invalid",
      `Bearer ${token} extra`,
    ]
  ) {
    await status(
      await f.handler(
        new Request("http://localhost/api/me", {
          headers: { Authorization: authorization },
        }),
      ),
      401,
    );
  }
  await status(
    await f.handler(
      new Request("http://localhost/api/me", {
        headers: { Cookie: `token=${token}` },
      }),
    ),
    401,
  );
  f.tokens.issued.delete(token);
  await status(await f.request("/api/me", "GET", undefined, token), 401);
});

Deno.test("roolimuutos, sulkeminen ja avaaminen vaikuttavat jo myönnettyihin tunnisteisiin", async () => {
  const f = fixture();
  const admin = await f.tokenFor(1);
  const editor = await f.tokenFor(2);
  await status(
    await f.request("/api/tasks", "POST", { title: "Allowed" }, editor),
    201,
  );
  await status(
    await f.request(
      `/api/users/${uuid(2)}`,
      "PATCH",
      { role: "viewer" },
      admin,
    ),
    200,
  );
  await status(await f.request("/api/me", "GET", undefined, editor), 200);
  await status(
    await f.request("/api/tasks", "POST", { title: "Denied" }, editor),
    403,
  );
  await status(
    await f.request(`/api/users/${uuid(2)}`, "PATCH", { active: false }, admin),
    200,
  );
  assert.equal((await f.accounts.findUserById(uuid(2)))?.tokenVersion, 1);
  await status(await f.request("/api/me", "GET", undefined, editor), 401);
  await status(
    await f.request(`/api/users/${uuid(2)}`, "PATCH", { active: true }, admin),
    200,
  );
  assert.equal((await f.accounts.findUserById(uuid(2)))?.tokenVersion, 2);
  await status(await f.request("/api/me", "GET", undefined, editor), 401);
  const login = await f.request("/api/login", "POST", {
    email: "user2@example.test",
    password: TEST_PASSWORD,
  });
  assert.equal(login.status, 200);
  await status(
    await f.request("/api/me", "GET", undefined, (await login.json()).token),
    200,
  );
});

Deno.test("uloskirjautuminen mitätöi kaikki käyttäjän tunnisteet", async () => {
  const f = fixture();
  const first = await f.tokenFor(3);
  const second = await f.tokenFor(3);
  await status(await f.request("/api/logout", "POST", undefined, first), 204);
  for (const stale of [first, second]) {
    await status(await f.request("/api/me", "GET", undefined, stale), 401);
  }
  await status(
    await f.request("/api/me", "GET", undefined, await f.tokenFor(2)),
    200,
  );
});

Deno.test("oma profiili hyväksyy vain nimen ja käyttäjänimen", async () => {
  const f = fixture();
  const token = await f.tokenFor(3);
  const response = await f.request("/api/me", "PATCH", {
    name: "New name",
    username: "new-name",
  }, token);
  assert.equal(response.status, 200);
  const user = (await response.json()).user;
  assert.equal(user.name, "New name");
  assert.equal(user.username, "new-name");
  safeUser(user);
  for (
    const body of [
      { role: "admin" },
      { email: "changed@example.test" },
      { active: false },
      { password: OTHER_PASSWORD },
      {},
    ]
  ) {
    await status(await f.request("/api/me", "PATCH", body, token), 400);
  }
  assert.equal((await f.accounts.findUserById(uuid(3)))?.role, "viewer");
});

Deno.test("salasanan vaihto tarkistaa nykyisen salasanan ja mitätöi vanhat tunnisteet", async () => {
  const f = fixture();
  const token = await f.tokenFor(3);
  const second = await f.tokenFor(3);
  await status(
    await f.request("/api/me/password", "PATCH", {
      currentPassword: OTHER_PASSWORD,
      password: OTHER_PASSWORD,
    }, token),
    401,
  );
  await status(await f.request("/api/me", "GET", undefined, token), 200);
  await status(
    await f.request("/api/me/password", "PATCH", {
      currentPassword: TEST_PASSWORD,
      password: OTHER_PASSWORD,
    }, token),
    204,
  );
  for (const stale of [token, second]) {
    await status(await f.request("/api/me", "GET", undefined, stale), 401);
  }
  await status(
    await f.request("/api/login", "POST", {
      email: "user3@example.test",
      password: TEST_PASSWORD,
    }),
    401,
  );
  await status(
    await f.request("/api/login", "POST", {
      email: "user3@example.test",
      password: OTHER_PASSWORD,
    }),
    200,
  );
});

Deno.test("ylläpitäjä luo, lukee, päivittää ja poistaa käyttäjän", async () => {
  const f = fixture();
  const admin = await f.tokenFor(1);
  const create = await f.request("/api/users", "POST", {
    email: "created@example.test",
    password: TEST_PASSWORD,
    role: "editor",
    name: "Created",
  }, admin);
  assert.equal(create.status, 201);
  const user = (await create.json()).user;
  assert.equal(user.role, "editor");
  safeUser(user);
  const read = await f.request(
    `/api/users/${user.id}`,
    "GET",
    undefined,
    admin,
  );
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).user, user);
  const login = await f.request("/api/login", "POST", {
    email: user.email,
    password: TEST_PASSWORD,
  });
  const oldToken = (await login.json()).token;
  const updated = await f.request(`/api/users/${user.id}`, "PATCH", {
    email: "UPDATED@example.test",
    name: "Updated",
    username: "updated",
    role: "viewer",
    password: OTHER_PASSWORD,
  }, admin);
  assert.equal(updated.status, 200);
  const changed = (await updated.json()).user;
  assert.equal(changed.email, "updated@example.test");
  assert.equal(changed.role, "viewer");
  safeUser(changed);
  await status(await f.request("/api/me", "GET", undefined, oldToken), 401);
  await status(
    await f.request(`/api/users/${user.id}`, "DELETE", undefined, admin),
    204,
  );
  await status(
    await f.request(`/api/users/${user.id}`, "GET", undefined, admin),
    404,
  );
  await status(
    await f.request(
      `/api/users/${user.id}`,
      "PATCH",
      { name: "Missing" },
      admin,
    ),
    404,
  );
  await status(
    await f.request(`/api/users/${user.id}`, "DELETE", undefined, admin),
    404,
  );
});

Deno.test("ylläpitäjän luonnin oletusrooli ja päivityksen kentät tarkistetaan", async () => {
  const f = fixture();
  const token = await f.tokenFor(1);
  const response = await f.request("/api/users", "POST", {
    email: "default@example.test",
    password: TEST_PASSWORD,
  }, token);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).user.role, "viewer");
  for (
    const body of [
      { role: "root" },
      { active: "false" },
      { passwordHash: "hash" },
      { tokenVersion: 9 },
      { email: "bad" },
      { password: "short" },
      {},
    ]
  ) {
    await status(
      await f.request(`/api/users/${uuid(3)}`, "PATCH", body, token),
      400,
    );
  }
  await status(
    await f.request(`/api/users/${uuid(3)}`, "PATCH", {
      email: "USER2@EXAMPLE.TEST",
    }, token),
    409,
  );
});

Deno.test("viimeistä aktiivista ylläpitäjää ja omaa tunnusta ei voi poistaa", async () => {
  const f = fixture();
  const token = await f.tokenFor(1);
  for (const body of [{ role: "viewer" }, { active: false }]) {
    await status(
      await f.request(`/api/users/${uuid(1)}`, "PATCH", body, token),
      409,
    );
  }
  await status(
    await f.request(`/api/users/${uuid(1)}`, "DELETE", undefined, token),
    409,
  );
  f.accounts.rows.set(uuid(4), account(4, "admin"));
  await status(
    await f.request(`/api/users/${uuid(1)}`, "DELETE", undefined, token),
    409,
  );
  await status(
    await f.request(`/api/users/${uuid(4)}`, "DELETE", undefined, token),
    204,
  );
});

Deno.test("vanha salasanaton tili ei voi korvata kirjautumiskykyistä ylläpitäjää", async () => {
  const f = fixture([
    account(1, "admin"),
    account(2, "viewer", { passwordHash: null }),
    account(3, "viewer", { passwordHash: null }),
  ]);
  const token = await f.tokenFor(1);
  await status(
    await f.request(`/api/users/${uuid(2)}`, "PATCH", { role: "admin" }, token),
    409,
  );
  await status(
    await f.request(
      `/api/users/${uuid(1)}`,
      "PATCH",
      { role: "viewer" },
      token,
    ),
    409,
  );
  await status(
    await f.request(`/api/users/${uuid(2)}`, "PATCH", {
      role: "admin",
      active: false,
    }, token),
    200,
  );
  await status(
    await f.request(`/api/users/${uuid(2)}`, "PATCH", { active: true }, token),
    409,
  );
  for (const index of [2, 3]) {
    await status(
      await f.request(`/api/users/${uuid(index)}`, "PATCH", {
        role: "admin",
        active: true,
        password: TEST_PASSWORD,
      }, token),
      200,
    );
    const login = await f.request("/api/login", "POST", {
      email: `user${index}@example.test`,
      password: TEST_PASSWORD,
    });
    assert.equal(login.status, 200);
    await status(
      await f.request(
        "/api/users",
        "GET",
        undefined,
        (await login.json()).token,
      ),
      200,
    );
  }
});

Deno.test("viewer lukee tehtävät, editor ja admin tekevät CRUDin", async () => {
  const f = fixture();
  const viewer = await f.tokenFor(3);
  const editor = await f.tokenFor(2);
  const admin = await f.tokenFor(1);
  await status(await f.request("/api/tasks"), 401);
  await status(await f.request("/api/tasks", "GET", undefined, viewer), 200);
  await status(
    await f.request("/api/tasks", "POST", { title: "Denied" }, viewer),
    403,
  );
  const created = await f.request("/api/tasks", "POST", {
    title: "Team task",
    content: "Details",
  }, editor);
  assert.equal(created.status, 201);
  const task = (await created.json()).task;
  assert.equal(task.createdBy, uuid(2));
  const read = await f.request(
    `/api/tasks/${task.id}`,
    "GET",
    undefined,
    viewer,
  );
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).task, task);
  for (const method of ["PATCH", "DELETE"]) {
    await status(
      await f.request(
        `/api/tasks/${task.id}`,
        method,
        method === "PATCH" ? { title: "Denied" } : undefined,
        viewer,
      ),
      403,
    );
  }
  const updated = await f.request(`/api/tasks/${task.id}`, "PATCH", {
    title: "Updated",
    content: null,
  }, admin);
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).task.content, null);
  await status(
    await f.request(`/api/tasks/${task.id}`, "DELETE", undefined, editor),
    204,
  );
  await status(
    await f.request(`/api/tasks/${task.id}`, "GET", undefined, viewer),
    404,
  );
  await status(
    await f.request(
      `/api/tasks/${task.id}`,
      "PATCH",
      { title: "Missing" },
      editor,
    ),
    404,
  );
  await status(
    await f.request(`/api/tasks/${task.id}`, "DELETE", undefined, editor),
    404,
  );
});

Deno.test("tehtävän tekijää ei voi väärentää ja listaus käyttää sivutusta", async () => {
  const f = fixture();
  const token = await f.tokenFor(2);
  await status(
    await f.request(
      "/api/tasks",
      "POST",
      { title: "Fake", createdBy: uuid(1) },
      token,
    ),
    400,
  );
  for (const title of ["", "   ", 123, null]) {
    await status(await f.request("/api/tasks", "POST", { title }, token), 400);
  }
  assert.equal(f.tasks.writes, 0);
  for (const title of ["First", "Second", "Third"]) {
    await status(await f.request("/api/tasks", "POST", { title }, token), 201);
  }
  const response = await f.request(
    "/api/tasks?limit=1&offset=1",
    "GET",
    undefined,
    token,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.pagination, { limit: 1, offset: 1 });
  assert.equal(body.tasks.length, 1);
  assert.equal(body.tasks[0].title, "Second");
  await status(
    await f.request("/api/tasks?limit=0", "GET", undefined, token),
    400,
  );
  assert.deepEqual(f.tasks.listCalls, [{ limit: 1, offset: 1 }]);
});

Deno.test("JSON-rajat, sisältötyyppi ja virheelliset rungot tarkistetaan ennen kirjoituksia", async () => {
  const f = fixture();
  const send = (body: string, type = "application/json") =>
    f.handler(
      new Request("http://localhost/api/register", {
        method: "POST",
        headers: { "Content-Type": type },
        body,
      }),
    );
  await status(await send("{}", "text/plain"), 415);
  for (const body of ["{", "null", "[]", "42", '"text"']) {
    await status(await send(body), 400);
  }
  await status(await send("x".repeat(16_385)), 413);
  await status(
    await f.handler(
      new Request("http://localhost/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      }),
    ),
    400,
  );
  assert.equal(f.accounts.writes, 0);
  assert.equal(f.hashCalls.length, 0);
});

Deno.test("kirjautumisyritys rajoitetaan ennen hidasta salasanatyötä", async () => {
  const addresses: string[] = [];
  const f = fixture(undefined, (address) => {
    addresses.push(address);
    return false;
  });
  for (const path of ["/api/login", "/api/register"]) {
    const response = await f.request(
      path,
      "POST",
      { email: "user1@example.test", password: TEST_PASSWORD },
      undefined,
      "192.0.2.10",
    );
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get("retry-after")) > 0);
    await response.body?.cancel();
  }
  assert.deepEqual(addresses, ["192.0.2.10", "192.0.2.10"]);
  assert.equal(f.hashCalls.length, 0);
  assert.equal(f.verifyCalls.length, 0);
  assert.equal(f.accounts.findByEmailCalls.length, 0);
});
