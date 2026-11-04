import type { Db, Sql, Storage, User } from "@ams/db";
import type { Env } from "./env";
import type { EventHub } from "./events/hub";

/** Everything a request handler may touch. Built once in server.ts, swapped in tests. */
export interface Deps {
  env: Env;
  db: Db;
  sql: Sql;
  storage: Storage;
  events: EventHub;
}

export type AuthUser = Pick<User, "id" | "email" | "name" | "role">;

export interface AppEnv {
  Variables: {
    deps: Deps;
    user: AuthUser;
  };
}
