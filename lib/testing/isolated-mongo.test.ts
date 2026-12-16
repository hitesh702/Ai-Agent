import assert from "node:assert/strict";
import { it } from "node:test";
import type { Connection } from "mongoose";
import { configuration, validateRequest, validateServer, verifyConnection, assertIsolatedTestDatabase } from "./isolated-mongo";

const run = "a".repeat(24);
const owner = { run, port: 49991, worker: 1, pid: 123, directory: "/tmp/smartcall-" + run };
const { uri, name, host, set } = configuration(owner);

it("accepts only the assigned worker and exact canonical loopback URI", () => {
  assert.equal(validateRequest(owner, uri, uri).name, name);
  for (const value of [
    undefined, "", "invalid", uri + "#", uri + "&dbName=other", uri.replace("mongodb:", "mongodb+srv:"),
    uri.replace("127.0.0.1", "example.org"), uri.replace(host, "user:pass@" + host),
    uri.replace("49991", "27017"), uri.replace(set, "rs0"), uri.replace(name, name + "/%ZZ"),
    ...["callai", "CallAI", "%63allai", "smartcall_production", "SmartCall_Production",
      "smartcall%5Fproduction", "%2573martcall_production", "other", "", name + "2",
      "../" + name].map(db => uri.replace(name, db)),
  ]) {
    assert.throws(() => validateRequest(owner, value, uri));
    assert.throws(() => validateRequest(owner, uri, value));
  }
  assert.throws(() => configuration({ ...owner, run: "callai" }));
});

it("refuses a different server, directory, primary or replica set", () => {
  const hello = { setName: set, me: host, primary: host, isWritablePrimary: true, hosts: [host] };
  validateServer(owner, owner.pid, owner.directory, hello);
  assert.throws(() => validateServer(owner, 999, owner.directory, hello));
  assert.throws(() => validateServer(owner, owner.pid, "/tmp", hello));
  for (const change of [{ setName: "rs0" }, { primary: "other" }, { hosts: [host, "other"] }]) {
    assert.throws(() => validateServer(owner, owner.pid, owner.directory, { ...hello, ...change }));
  }
});

it("blocks direct execution and unowned cleanup before touching a connection", async () => {
  assert.throws(assertIsolatedTestDatabase, /isolation/);
  await assert.rejects(verifyConnection({} as Connection), /isolation/);
});
