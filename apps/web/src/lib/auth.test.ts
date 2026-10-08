import { beforeAll, describe, expect, test } from "bun:test";
import { account, session, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import { createAuth, type Auth } from "./auth";

let db: Db;
let auth: Auth;

const credentials = { name: "Ada", email: "ada@example.com", password: "correct horse" };

function cookieHeaders(setCookie: string | null): Headers {
  if (setCookie === null) throw new Error("expected a Set-Cookie header");
  // Reduce each cookie to name=value, as a browser would send it back.
  const pairs = setCookie.split(/,(?=\s*[^;,]+=)/).map((c) => c.split(";")[0]?.trim() ?? "");
  return new Headers({ cookie: pairs.join("; ") });
}

async function failure(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch {
    return;
  }
  throw new Error("expected the call to be rejected");
}

async function signIn(password: string) {
  return auth.api.signInEmail({ body: { email: credentials.email, password }, returnHeaders: true });
}

beforeAll(async () => {
  db = await createTestDb();
  auth = createAuth(db, { secret: "test-secret-test-secret-test-secret-123", baseURL: "http://localhost:3000" });
});

describe("email + password auth", () => {
  test("sign-up creates a user and a credential account with a hashed password", async () => {
    await auth.api.signUpEmail({ body: credentials });
    const [created] = await db.select().from(user).where(eq(user.email, credentials.email));
    expect(created?.name).toBe("Ada");
    const [acct] = await db.select().from(account).where(eq(account.userId, created?.id ?? ""));
    expect(acct?.providerId).toBe("credential");
    expect(acct?.password).toBeTruthy();
    expect(acct?.password).not.toBe(credentials.password);
    expect(acct?.password).not.toContain(credentials.password);
  });

  test("duplicate email sign-up fails", async () => {
    await failure(auth.api.signUpEmail({ body: credentials }));
  });

  test("password shorter than 8 characters fails", async () => {
    await failure(auth.api.signUpEmail({ body: { name: "Bob", email: "bob@example.com", password: "short" } }));
    const rows = await db.select().from(user).where(eq(user.email, "bob@example.com"));
    expect(rows).toHaveLength(0);
  });

  test("wrong password fails", async () => {
    await failure(signIn("wrong password"));
  });

  test("sign-in, getSession and sign-out round trip", async () => {
    const { headers, response } = await signIn(credentials.password);
    expect(response.token).toBeTruthy();
    const requestHeaders = cookieHeaders(headers.get("set-cookie"));

    const current = await auth.api.getSession({ headers: requestHeaders });
    expect(current?.user.email).toBe(credentials.email);

    await auth.api.signOut({ headers: requestHeaders });
    expect(await auth.api.getSession({ headers: requestHeaders })).toBeNull();
    const remaining = await db.select().from(session).where(eq(session.token, response.token));
    expect(remaining).toHaveLength(0);
  });
});
