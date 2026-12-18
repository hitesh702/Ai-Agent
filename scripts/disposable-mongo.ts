import { execFileSync, fork, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import mongoose from "mongoose";
import { isolatedRuntimeDatabaseError } from "../lib/db/database-name";
import { configuration, validateServer, verifyProcess } from "../lib/testing/isolated-mongo";
import files from "./mongo-tests.json";

async function freePort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  socket.close();
  await once(socket, "close");
  if (!address || typeof address === "string" || address.port === 27017) throw new Error("Invalid port");
  return address.port;
}

async function main() {
  const sandbox = realpathSync(process.cwd());
  const temporaryDirectory = realpathSync(tmpdir());
  if (existsSync(".env") || sandbox !== temporaryDirectory ||
      !/^smartcall-tests-[a-zA-Z0-9]{6}$/.test(basename(sandbox))) {
    throw new Error("Use the clean test sandbox");
  }
  const suite = process.argv[2];
  if (!["integration", "security", "probe"].includes(suite)) throw new Error("Unknown suite");
  const allowed = suite === "probe" ? ["probe"] :
    files.filter(f => suite === "integration" || f.startsWith("tests/security/"));
  const selected = process.argv.length > 3 ? process.argv.slice(3) : allowed;
  if (!selected.length || selected.some(file => !allowed.includes(file))) throw new Error("Unknown test file");
  const port = await freePort();
  const run = randomBytes(12).toString("hex");
  const directory = join(realpathSync(tmpdir()), "smartcall-" + run);
  const host = "127.0.0.1:" + port;
  const set = "rs_" + run;
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, HOME: directory, TMPDIR: directory };
  mkdirSync(directory, { mode: 0o700 });
  const original = statSync(directory);
  const server = spawn("mongod", ["--dbpath", directory, "--bind_ip", "127.0.0.1",
    "--port", String(port), "--replSet", set, "--nounixsocket", "--setParameter", "enableTestCommands=1", "--logpath", join(directory, "mongo.log")],
    { env, stdio: "inherit" });
  const stopped = new Promise<void>(resolve => {
    server.once("close", () => resolve());
    server.on("error", () => { process.exitCode = 1; });
  });
  let child: ChildProcess | undefined;
  let interrupted = false;
  function interrupt() {
    interrupted = true;
    process.exitCode = 1;
    child?.kill();
    server.kill();
  }
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  server.once("exit", () => child?.kill());
  const client = new mongoose.mongo.MongoClient("mongodb://" + host + "/admin?directConnection=true",
    { serverSelectionTimeoutMS: 3000 });
  try {
    if (!server.pid) throw new Error("Local mongod required");
    const owner = { run, directory, port, pid: server.pid, worker: 1 };
    function listenerOwned() {
      if (interrupted || server.exitCode !== null || server.signalCode) throw new Error("mongod stopped");
      try {
        const output = execFileSync("lsof", ["-nP", "-a", "-p", String(owner.pid),
          "-iTCP@" + host, "-sTCP:LISTEN", "-Fn"], { env, encoding: "utf8", stdio: "pipe" });
        return output.split("\n").includes("n" + host);
      } catch {
        return false;
      }
    }
    for (let i = 0; i < 100 && !listenerOwned(); i++) await delay(100);
    if (!listenerOwned()) throw new Error("Cannot establish listener ownership with lsof");
    await client.connect();
    const identity = await verifyProcess(client, owner);
    const admin = client.db("admin");
    await admin.command({ replSetInitiate: { _id: set, members: [{ _id: 0, host }] } });
    for (let i = 0; i < 150; i++) {
      if ((await admin.command({ hello: 1 })).isWritablePrimary) break;
      await delay(100);
    }
    validateServer(owner, identity.pid, identity.path, await admin.command({ hello: 1 }));
    console.log("Verified local primary", host, set, "pid", owner.pid, directory);
    for (const [index, file] of selected.entries()) {
      if (!listenerOwned()) throw new Error("Lost mongod ownership");
      const assignment = { ...owner, worker: index + 1 };
      const { uri } = configuration(assignment);
      const isolatedError = isolatedRuntimeDatabaseError(uri, "worker");
      if (isolatedError) throw new Error(isolatedError);
      child = fork("scripts/mongo-worker.ts", [], {
        execArgv: ["--import", "tsx", "--test", "--experimental-test-isolation=none", "--test-force-exit"], timeout: 300000,
        env: { ...env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: file.startsWith("tests/security/") ? "development" : "test", SMARTCALL_WORKER: "1", AUTH_SECRET: run + run,
          SUPPRESSION_HMAC_SECRET: `synthetic-suppression-${run}`,
          SUPPRESSION_HMAC_VERSION: "1",
          MONGODB_URI: uri, TEST_MONGODB_URI: uri, DOTENV_CONFIG_PATH: "/dev/null" },
      });
      let completed = false;
      let unsafe = false;
      child.on("message", message => {
        if (message === "complete") completed = true;
        if (message === "isolation-failed") unsafe = true;
      });
      child.send({ owner: assignment, file });
      const [code] = await once(child, "exit");
      child = undefined;
      if (!completed || unsafe) throw new Error("Worker lost isolation or failed to finish: " + file);
      if (code !== 0) {
        process.exitCode = 1;
        console.error("Failed", file);
      }
    }
  } finally {
    await client.close().catch(() => { process.exitCode = 1; });
    server.kill("SIGTERM");
    const timer = setTimeout(() => server.kill("SIGKILL"), 10000);
    await stopped;
    clearTimeout(timer);
    const current = statSync(directory);
    if (current.dev !== original.dev || current.ino !== original.ino || realpathSync(directory) !== directory) {
      throw new Error("Refusing cleanup of replaced directory");
    }
    rmSync(directory, { recursive: true });
    if (existsSync(directory)) throw new Error("Incomplete cleanup");
    console.log("mongod closed and directory removed", server.pid, directory);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
