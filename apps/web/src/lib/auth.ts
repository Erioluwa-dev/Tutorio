import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { account, session, user, verification, type Db } from "@tutorio/db";

export const MIN_PASSWORD_LENGTH = 8;
const SEVEN_DAYS = 60 * 60 * 24 * 7;

export function createAuth(db: Db, options: { secret: string; baseURL?: string }) {
  return betterAuth({
    secret: options.secret,
    ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
    emailAndPassword: { enabled: true, minPasswordLength: MIN_PASSWORD_LENGTH },
    session: { expiresIn: SEVEN_DAYS, updateAge: 60 * 60 * 24 },
  });
}

export type Auth = ReturnType<typeof createAuth>;
