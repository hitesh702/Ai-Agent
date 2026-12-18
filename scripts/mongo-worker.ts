import { once } from "node:events";
import { Socket } from "node:net";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { after, describe, it } from "node:test";
import mongoose from "mongoose";
import { isolatedRuntimeDatabaseError } from "../lib/db/database-name";
import { authorizeWorker, validateRequest, verifyConnection, type Worker } from "../lib/testing/isolated-mongo";

if (!process.send || !process.connected) throw new Error("Launcher IPC required");
process.on("disconnect", () => process.exit(1));

describe("disposable MongoDB", async () => {
  const [{ owner, file }] = await once(process, "message") as [{ owner: Worker; file: string }];
  const { uri, name } = validateRequest(owner, process.env.MONGODB_URI, process.env.TEST_MONGODB_URI);
  const isolatedError = isolatedRuntimeDatabaseError(uri, "worker");
  if (isolatedError) throw new Error(isolatedError);
  // Block outbound HTTP, SDK, SMTP and fetch sockets, including redirects.
  const ports = new Set([owner.port]);
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (first?.host !== "127.0.0.1" || !ports.has(Number(first.port)) || first.path) {
      throw new Error("External network disabled in database tests");
    }
    return Reflect.apply(connect, this, args);
  } as typeof connect;

  if (mongoose.connection.readyState !== 0 || mongoose.connection.getClient()) {
    throw new Error("Unexpected existing MongoDB client");
  }
  // No models are imported until the native client and Mongoose binding both pass.
  const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 3000, monitorCommands: true });
  await client.connect();
  await authorizeWorker(owner, client);
  mongoose.connection.setClient(client);
  await verifyConnection(mongoose.connection);
  console.log("Verified worker", name, file);
  const testPath = resolve(file);
  const load = createRequire(resolve("package.json"));
  let close: (() => Promise<void>) | undefined;
  if (file.startsWith("tests/security/")) {
    // Next forks compiler helpers. They must not inherit the Node test runner flags.
    process.execArgv.length = 0;
    const { startTestHttp } = load("./scripts/test-http.ts") as typeof import("./test-http");
    close = await startTestHttp(owner.directory, port => ports.add(port));
  }
  describe(file, () => {
    if (file === "probe") it("verified binding", () => verifyConnection(mongoose.connection));
    else load(testPath);
    after(async () => {
      await close?.();
      await mongoose.disconnect();
      process.send?.("complete");
      process.channel?.unref();
    });
  });
});
