import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contactInboxEmail, verificationEmail, welcomeEmail } from "./templates";

describe("email templates", () => {
  it("escapes names and does not include a secret", () => {
    const welcome = welcomeEmail("<script>");
    assert.equal(welcome.html.includes("<script>"), false);
    assert.match(welcome.subject, /Smartcall/);
    const verify = verificationEmail("Asha", "https://smartcall.in/verify-email?token=abc");
    assert.match(verify.text, /verify-email/);
    const contact = contactInboxEmail({
      name: "Asha",
      email: "asha@example.com",
      subject: "Pricing",
      message: "Hello",
    });
    assert.match(contact.text, /asha@example.com/);
    assert.equal(JSON.stringify(contact).includes("SMTP_PASS"), false);
  });
});
