import type { Connection, mongo } from "mongoose";

const nodeProcess = process as NodeJS.Process & { send?: (message: string) => void };

export type Instance = { run: string; port: number; pid: number; directory: string };
export type Worker = Instance & { worker: number };

function check(ok: unknown): asserts ok {
  if (!ok) {
    if (nodeProcess.env.SMARTCALL_WORKER && nodeProcess.connected) nodeProcess.send?.("isolation-failed");
    throw new Error("MongoDB isolation check failed. Use the disposable test launcher.");
  }
}

export function configuration(owner: Worker) {
  const { run, port, worker, pid, directory } = owner;
  check(typeof run === "string" && /^[a-f0-9]{24}$/.test(run));
  check(Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 27017);
  check(Number.isSafeInteger(worker) && worker > 0 && worker <= 9999);
  check(Number.isSafeInteger(pid) && pid > 1 && directory?.endsWith("/smartcall-" + run));
  const name = "smartcall_test_" + run + "_w" + worker;
  const host = "127.0.0.1:" + port;
  const set = "rs_" + run;
  const uri = "mongodb://" + host + "/" + name + "?replicaSet=" + set + "&directConnection=true";
  return { name, host, set, uri };
}

// Compare the complete, canonical string before any URL normalization or decoding.
export function validateRequest(owner: Worker, requested?: string, test?: string) {
  const expected = configuration(owner);
  check(requested === expected.uri && test === expected.uri);
  return expected;
}

export function validateServer(owner: Worker, pid: unknown, path: unknown, hello: mongo.Document) {
  const { host, set } = configuration(owner);
  check(pid === owner.pid && path === owner.directory);
  check(hello.setName === set && hello.me === host && hello.primary === host &&
    hello.isWritablePrimary === true && hello.hosts?.length === 1 && hello.hosts[0] === host);
}

export async function verifyProcess(client: mongo.MongoClient, owner: Instance) {
  const admin = client.db("admin");
  const status = await admin.command({ serverStatus: 1 });
  const options = await admin.command({ getCmdLineOpts: 1 });
  check(status.pid === owner.pid && options.parsed?.storage?.dbPath === owner.directory &&
    options.parsed.net.port === owner.port && options.parsed.net.bindIp === "127.0.0.1" &&
    options.parsed.replication.replSet === "rs_" + owner.run);
  return { pid: status.pid, path: options.parsed.storage.dbPath };
}

// Next's server bundle and the test runner share this process and native client.
const state = process as NodeJS.Process & {
  smartcallIsolation?: { owner: Worker; client: mongo.MongoClient; processId: string };
};

export async function authorizeWorker(owner: Worker, client: mongo.MongoClient) {
  check(!state.smartcallIsolation && nodeProcess.connected && nodeProcess.send);
  const expected = validateRequest(owner, process.env.MONGODB_URI, process.env.TEST_MONGODB_URI);
  check(client.db().databaseName === expected.name && client.options.directConnection &&
    client.options.replicaSet === expected.set && client.options.hosts.length === 1 &&
    client.options.hosts[0].toString() === expected.host);
  const { pid, path } = await verifyProcess(client, owner);
  const hello = await client.db().command({ hello: 1 });
  validateServer(owner, pid, path, hello);
  const processId = hello.topologyVersion?.processId?.toHexString();
  check(processId);
  state.smartcallIsolation = { owner: Object.freeze({ ...owner }), client, processId };
}

export function assertIsolatedTestDatabase() {
  const owned = state.smartcallIsolation;
  check(owned && nodeProcess.connected);
  return validateRequest(owned.owner, process.env.MONGODB_URI, process.env.TEST_MONGODB_URI);
}

export async function verifyConnection(connection: Connection) {
  const { name } = assertIsolatedTestDatabase();
  const owned = state.smartcallIsolation;
  check(owned && connection.readyState === 1 && connection.getClient() === owned.client &&
    connection.name === name && connection.db?.databaseName === name &&
    connection.host === "127.0.0.1" && connection.port === owned.owner.port);
  // The topology process id changes on every server restart, even with the same PID.
  const { owner, client, processId } = owned;
  const hello = await client.db().command({ hello: 1 });
  check(hello.topologyVersion?.processId?.toHexString() === processId);
  validateServer(owner, owner.pid, owner.directory, hello);
}
