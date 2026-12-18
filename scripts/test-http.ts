import { cpSync, mkdtempSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { resolve, join, basename } from "node:path";
import { once } from "node:events";
import next from "next";

export async function startTestHttp(directory: string, allowPort: (port: number) => void) {
  // Next always searches for .env, even in test mode. Give it a private root.
  const dir = mkdtempSync(join(directory, "http-"));
  for (const file of ["app", "component", "lib", "public", "next.config.ts", "package.json",
    "postcss.config.mjs", "tsconfig.json", "proxy.ts"]) {
    cpSync(file, join(dir, file), { recursive: true, filter: source => !basename(source).startsWith(".env") });
  }
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
  process.chdir(dir);
  if (process.env.SMARTCALL_WORKER === "1") {
    const { isolatedRuntimeDatabaseError } = await import("../lib/db/database-name");
    const isolatedError = isolatedRuntimeDatabaseError(process.env.MONGODB_URI ?? "", "worker");
    if (isolatedError) throw new Error(isolatedError);
  }
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing HTTP listener");
  const port = address.port;
  allowPort(port);
  process.env.TEST_BASE_URL = "http://127.0.0.1:" + port;
  const app = next({ dir, dev: true, webpack: true, hostname: "127.0.0.1", port });
  await app.prepare();
  server.on("request", app.getRequestHandler());
  return async () => {
    server.close();
    server.closeAllConnections();
    await app.close();
  };
}
