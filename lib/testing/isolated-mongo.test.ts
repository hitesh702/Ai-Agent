import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { assertIsolatedTestDatabase, databaseNameFromUri } from "./isolated-mongo";

const saved = {
  TEST_MONGODB_URI: process.env.TEST_MONGODB_URI,
  MONGODB_URI: process.env.MONGODB_URI,
};

afterEach(() => {
  if (saved.TEST_MONGODB_URI === undefined) delete process.env.TEST_MONGODB_URI;
  else process.env.TEST_MONGODB_URI = saved.TEST_MONGODB_URI;
  if (saved.MONGODB_URI === undefined) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = saved.MONGODB_URI;
});

describe("isolated test database guard", () => {
  it("reads the database name and ignores the query string", () => {
    assert.equal(
      databaseNameFromUri("mongodb://127.0.0.1:27991/callai_stage2_test?replicaSet=rs0"),
      "callai_stage2_test",
    );
  });

  it("rejects a missing URI and any database named callai", () => {
    delete process.env.TEST_MONGODB_URI;
    assert.throws(() => assertIsolatedTestDatabase(), /TEST_MONGODB_URI is unset/);

    process.env.TEST_MONGODB_URI = "mongodb://127.0.0.1:27991/callai";
    assert.throws(() => assertIsolatedTestDatabase(), /callai/);
    process.env.TEST_MONGODB_URI = "mongodb://127.0.0.1:27991/CallAI";
    assert.throws(() => assertIsolatedTestDatabase(), /CallAI/);
  });

  it("points MONGODB_URI at the dedicated test database", () => {
    process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/callai";
    process.env.TEST_MONGODB_URI = "mongodb://127.0.0.1:27991/callai_stage2_test";
    const checked = assertIsolatedTestDatabase();
    assert.equal(checked.name, "callai_stage2_test");
    assert.equal(process.env.MONGODB_URI, "mongodb://127.0.0.1:27991/callai_stage2_test");
  });
});
