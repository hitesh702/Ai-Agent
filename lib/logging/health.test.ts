import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildHealthReport } from "./health";

describe("health report", () => {
  it("keeps the application up when the database answers", async () => {
    const report = await buildHealthReport(async () => {});
    assert.deepEqual(report, { application: "up", database: "up" });
  });

  it("keeps the application up when the database ping fails", async () => {
    const report = await buildHealthReport(async () => {
      throw new Error("mongodb://user:secret@host/callai");
    });
    assert.deepEqual(report, { application: "up", database: "down" });
    assert.equal(JSON.stringify(report).includes("secret"), false);
    assert.equal(JSON.stringify(report).includes("mongodb"), false);
  });

  it("stops waiting after the timeout", async () => {
    const started = Date.now();
    const report = await buildHealthReport(() => new Promise(() => {}), 30);
    assert.equal(report.application, "up");
    assert.equal(report.database, "down");
    assert.ok(Date.now() - started < 1_000);
  });
});
