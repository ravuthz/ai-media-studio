import { createDb, LocalStorage, runMigrations } from "@ams/db";
import { createApp } from "./app";
import { loadEnv } from "./env";
import { EventHub } from "./events/hub";
import { withSendfile } from "./http";

const env = loadEnv();
await runMigrations(env.DATABASE_URL);

const { db, sql } = createDb(env.DATABASE_URL, { max: 20 });
const events = new EventHub(sql);
await events.start();
const app = createApp({ env, db, sql, storage: new LocalStorage(env.STORAGE_DIR), events });

const server = Bun.serve({
  port: env.PORT,
  fetch: withSendfile(app.fetch),
  maxRequestBodySize: env.MAX_UPLOAD_BYTES,
  // SSE streams and long uploads must not be cut by the idle timeout.
  idleTimeout: 255,
});
console.log(`api listening on http://localhost:${server.port}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await server.stop();
    await events.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
