import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { readWhatsAppConfig } from "./config";
import { verifyWhatsAppSignature } from "./signature";

describe("WhatsApp configuration", () => {
  it("stays disabled unless official credentials are explicitly enabled", () => {
    const previous = process.env.WHATSAPP_ENABLED;
    delete process.env.WHATSAPP_ENABLED;
    try {
      assert.deepEqual(readWhatsAppConfig(), { enabled: false, reason: "disabled" });
      process.env.WHATSAPP_ENABLED = "true";
      assert.deepEqual(readWhatsAppConfig(), { enabled: false, reason: "not_configured" });
    } finally {
      if (previous === undefined) delete process.env.WHATSAPP_ENABLED;
      else process.env.WHATSAPP_ENABLED = previous;
    }
  });

  it("accepts the official body signature and rejects a mismatch", () => {
    const body = "{\"entry\":[]}";
    const secret = "app-secret";
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    assert.equal(verifyWhatsAppSignature(body, signature, secret), true);
    assert.equal(verifyWhatsAppSignature(body, signature, "other"), false);
    assert.equal(verifyWhatsAppSignature(body, null, secret), false);
  });
});
