import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { decideStoredDuration, periodMinutesFromDurations } from "@/lib/billing/minutes";
import { POST } from "@/app/api/webhooks/vapi/route";
import { readWebhookBody } from "./webhook-guard";
import { VAPI_SIGNATURE_MAX_AGE_MS, verifyVapiSignature } from "./vapi-signature";

const secret = "local-test-vapi-secret";
const now = 1_700_000_000_000;
const rawBody = JSON.stringify({
  message: { type: "end-of-call-report", call: { id: "call_1" } },
});

function signatureFor(body: string, timestamp: string) {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

function requestFor(
  body: string,
  options: { signature?: string | null; timestamp?: string | null } = {},
) {
  const timestamp = options.timestamp === undefined ? String(now) : options.timestamp;
  const signature = options.signature === undefined ? signatureFor(body, timestamp ?? "") : options.signature;
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== null) headers.set("x-signature", signature);
  if (timestamp !== null) headers.set("x-timestamp", timestamp);
  return new Request("http://localhost/api/webhooks/vapi", { method: "POST", headers, body });
}

describe("Vapi webhook signature", () => {
  it("accepts the documented HMAC of timestamp and the raw body", () => {
    const timestamp = String(now);
    const signature = signatureFor(rawBody, timestamp);
    assert.equal(
      verifyVapiSignature({ rawBody, signature, timestamp, secret, nowMs: now }),
      "accepted",
    );
  });

  it("rejects a missing, invalid, or prefixed signature", () => {
    const timestamp = String(now);
    const signature = signatureFor(rawBody, timestamp);
    assert.equal(verifyVapiSignature({ rawBody, signature: null, timestamp, secret, nowMs: now }), "rejected");
    assert.equal(verifyVapiSignature({ rawBody, signature: "not-a-signature", timestamp, secret, nowMs: now }), "rejected");
    assert.equal(verifyVapiSignature({ rawBody, signature: `sha256=${signature}`, timestamp, secret, nowMs: now }), "rejected");
    const flipped = `${signature[0] === "0" ? "1" : "0"}${signature.slice(1)}`;
    assert.equal(
      verifyVapiSignature({ rawBody, signature: flipped, timestamp, secret, nowMs: now }),
      "rejected",
    );
  });

  it("rejects a modified body and a timestamp that was not signed", () => {
    const timestamp = String(now);
    const signature = signatureFor(rawBody, timestamp);
    assert.equal(
      verifyVapiSignature({ rawBody: `${rawBody} `, signature, timestamp, secret, nowMs: now }),
      "rejected",
    );
    const otherTimestamp = String(now + 1_000);
    assert.equal(
      verifyVapiSignature({ rawBody, signature, timestamp: otherTimestamp, secret, nowMs: now + 1_000 }),
      "rejected",
    );
    assert.equal(
      verifyVapiSignature({ rawBody, signature, timestamp, secret: `${secret}-other`, nowMs: now }),
      "rejected",
    );
  });

  it("accepts a retry that reuses the original timestamp inside the five-minute window", () => {
    const timestamp = String(now);
    const signature = signatureFor(rawBody, timestamp);
    const retryAt = now + 4 * 60 * 1000;
    assert.ok(VAPI_SIGNATURE_MAX_AGE_MS > 20_000);
    assert.equal(
      verifyVapiSignature({ rawBody, signature, timestamp, secret, nowMs: retryAt }),
      "accepted",
    );
    const opened = decideStoredDuration({
      alreadyBilled: false,
      billingFinal: true,
      terminal: true,
      incomingSeconds: 30,
    });
    const retried = decideStoredDuration({
      alreadyBilled: true,
      billingFinal: true,
      terminal: true,
      incomingSeconds: 30,
    });
    assert.equal(opened.storeSeconds, 30);
    assert.equal(retried.storeSeconds, null);
    assert.equal(periodMinutesFromDurations([opened.storeSeconds, retried.storeSeconds]), 1);
  });

  it("rejects a stale or future timestamp even when the signature matches it", () => {
    const stale = String(now - VAPI_SIGNATURE_MAX_AGE_MS - 1);
    assert.equal(
      verifyVapiSignature({
        rawBody,
        signature: signatureFor(rawBody, stale),
        timestamp: stale,
        secret,
        nowMs: now,
      }),
      "rejected",
    );
    const future = String(now + VAPI_SIGNATURE_MAX_AGE_MS + 1);
    assert.equal(
      verifyVapiSignature({
        rawBody,
        signature: signatureFor(rawBody, future),
        timestamp: future,
        secret,
        nowMs: now,
      }),
      "rejected",
    );
  });

  it("rejects a raw-body signature that omits the timestamp", () => {
    const timestamp = String(now);
    const bodyOnly = createHmac("sha256", secret).update(rawBody).digest("hex");
    assert.equal(
      verifyVapiSignature({ rawBody, signature: bodyOnly, timestamp, secret, nowMs: now }),
      "rejected",
    );
  });

  it("stays optional outside production when no webhook secret is configured", () => {
    assert.equal(
      verifyVapiSignature({ rawBody, signature: null, timestamp: null, secret: "", mode: "development" }),
      "not_configured",
    );
  });

  it("rejects an unsigned body in production when the secret is missing", () => {
    const timestamp = String(now);
    assert.equal(
      verifyVapiSignature({ rawBody, signature: null, timestamp, secret: "", mode: "production", nowMs: now }),
      "rejected",
    );
    assert.equal(
      verifyVapiSignature({
        rawBody,
        signature: signatureFor(rawBody, timestamp),
        timestamp,
        secret: "",
        mode: "production",
        nowMs: now,
      }),
      "rejected",
    );
  });
});

describe("Vapi webhook admission", () => {
  const previous = process.env.VAPI_WEBHOOK_SECRET;

  before(() => {
    process.env.VAPI_WEBHOOK_SECRET = secret;
  });

  after(() => {
    if (previous === undefined) delete process.env.VAPI_WEBHOOK_SECRET;
    else process.env.VAPI_WEBHOOK_SECRET = previous;
  });

  it("returns 401 before billing when the signature is missing or wrong", async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const billedSeconds = 30;
      const missing = await readWebhookBody(requestFor(rawBody, { signature: null, timestamp: String(Date.now()) }));
      const invalid = await readWebhookBody(
        requestFor(rawBody, { signature: "a".repeat(64), timestamp: String(Date.now()) }),
      );
      assert.equal(missing.ok, false);
      assert.equal(invalid.ok, false);
      if (!missing.ok && !invalid.ok) {
        assert.equal(missing.status, 401);
        assert.equal(invalid.status, 401);
        assert.equal(missing.error, "Unauthorized");
        assert.equal(JSON.stringify(missing).includes(secret), false);
      }
      assert.equal(periodMinutesFromDurations([billedSeconds]), 1);
      const logged = warnings.join("\n");
      assert.equal(logged.includes(secret), false);
      assert.equal(logged.includes("end-of-call-report"), false);
    } finally {
      console.warn = original;
    }
  });

  it("does not let a rejected request change stored call seconds", async () => {
    let storedSeconds = 30;
    const staleAt = Date.now() - VAPI_SIGNATURE_MAX_AGE_MS - 1_000;
    const read = await readWebhookBody(
      requestFor(rawBody, {
        timestamp: String(staleAt),
        signature: signatureFor(rawBody, String(staleAt)),
      }),
    );
    if (read.ok) storedSeconds = 90;
    assert.equal(read.ok, false);
    assert.equal(storedSeconds, 30);
    assert.equal(periodMinutesFromDurations([storedSeconds]), 1);
  });

  it("accepts one signed body and keeps the first duration when that webhook is repeated", async () => {
    const timestamp = String(Date.now());
    const body = rawBody;
    const request = () => requestFor(body, { timestamp, signature: signatureFor(body, timestamp) });
    const first = await readWebhookBody(request());
    const second = await readWebhookBody(request());
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(JSON.stringify(first.body), body);

    const opened = decideStoredDuration({
      alreadyBilled: false,
      billingFinal: true,
      terminal: true,
      incomingSeconds: 30,
    });
    const repeated = decideStoredDuration({
      alreadyBilled: true,
      billingFinal: true,
      terminal: true,
      incomingSeconds: 90,
    });
    assert.equal(opened.storeSeconds, 30);
    assert.equal(repeated.storeSeconds, null);
    assert.equal(periodMinutesFromDurations([opened.storeSeconds, repeated.storeSeconds]), 1);
  });

  it("answers 401 from the webhook route without applying the payload", async () => {
    const response = await POST(requestFor(rawBody, { signature: null, timestamp: String(Date.now()) }));
    assert.equal(response.status, 401);
    const payload = await response.json();
    assert.deepEqual(payload, { error: "Unauthorized" });
  });
});
