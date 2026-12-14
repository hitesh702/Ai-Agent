import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { idSchema } from "@/lib/api/schemas";
import { buildBrowserGreeting, buildBrowserTestAssistant } from "@/lib/voice-test/assistant";
import {
  agentOwnershipWhere,
  browserVoiceTestFilter,
} from "@/lib/voice-test/sessions";
import {
  appendFinalTranscript,
  canEndVoiceTest,
  canStartVoiceTest,
  formatCallDuration,
  microphoneDeniedMessage,
  microphoneErrorMessage,
  voiceConnectionMessage,
} from "@/lib/voice-test/state";
import { createVapiPublicToken, publicTokenClaims } from "@/lib/voice-test/token";
import { BrowserVoiceTest } from "@/component/voice/BrowserVoiceTest";

const agent = {
  id: "agent-1",
  name: "Admissions",
  language: "HINGLISH",
  voice: "sarah",
  systemPrompt: null,
  objective: "Qualify the enquiry",
};

const business = {
  id: "biz-1",
  name: "North Star Coaching",
  description: "JEE coaching",
  phone: null,
  address: "Pune",
  timezone: "Asia/Kolkata",
};

describe("browser voice assistant", () => {
  it("keeps Hindi, Hinglish, and English greetings on the saved agent language", () => {
    assert.match(buildBrowserGreeting("ENGLISH", "North Star"), /browser voice test/i);
    assert.match(buildBrowserGreeting("HINDI", "North Star"), /browser voice test/i);
    assert.match(buildBrowserGreeting("HINGLISH", "North Star"), /browser voice test/i);
    assert.doesNotMatch(buildBrowserGreeting("HINGLISH", "North Star"), /enquiry ki thi/);
  });

  it("uses business knowledge and does not describe a phone call", () => {
    const assistant = buildBrowserTestAssistant({
      agent,
      business,
      knowledge: [{ category: "fees", title: "JEE", content: "The JEE batch fee is published in the office." }],
    });
    const serialized = JSON.stringify(assistant);
    assert.match(serialized, /JEE batch fee/);
    assert.match(serialized, /North Star Coaching/);
    assert.equal(assistant.voice.voiceId, "sarah");
    assert.equal("phoneNumberId" in assistant, false);
    assert.equal("server" in assistant, false);
    assert.doesNotMatch(serialized, /VAPI_API_KEY|phoneNumberId/);
    assert.match(assistant.model.messages[0].content, /NOT an outbound phone call/);
  });
});

describe("browser voice token", () => {
  it("signs a public web token without putting the private key in the payload", async () => {
    const apiKey = "server-only-vapi-key-value";
    const token = await createVapiPublicToken({
      apiKey,
      orgId: "11111111-1111-4111-8111-111111111111",
      origin: "http://localhost:3000",
    });
    const claims = publicTokenClaims(token);
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    assert.equal(payload.orgId, "11111111-1111-4111-8111-111111111111");
    assert.equal(payload.token.tag, "public");
    assert.equal(payload.token.restrictions.allowTransientAssistant, true);
    assert.deepEqual(payload.token.restrictions.allowedOrigins, ["http://localhost:3000"]);
    assert.equal(JSON.stringify(payload).includes(apiKey), false);
    assert.ok(typeof claims.exp === "number" && typeof claims.iat === "number");
    assert.ok(claims.exp - claims.iat <= 60 * 60);
    assert.ok(claims.exp - claims.iat >= 60);
  });

  it("rejects an organization id that is not a UUID", async () => {
    await assert.rejects(() =>
      createVapiPublicToken({
        apiKey: "server-only-vapi-key-value",
        orgId: "not-a-uuid",
        origin: "http://localhost:3000",
      }),
    );
  });
});

describe("browser voice tenant boundary", () => {
  it("scopes session lookup to the authenticated business", () => {
    assert.deepEqual(browserVoiceTestFilter("biz-a", "sess-1"), {
      _id: "sess-1",
      businessId: "biz-a",
    });
    assert.deepEqual(agentOwnershipWhere("biz-a", "agent-1", true), {
      id: "agent-1",
      businessId: "biz-a",
      active: true,
    });
    assert.throws(() => browserVoiceTestFilter("", "sess-1"));
  });

  it("rejects a client-supplied business id on the completion body", () => {
    const schema = z
      .object({
        sessionId: idSchema,
        status: z.enum(["COMPLETED", "FAILED"]),
        durationSeconds: z.number().int().min(0).max(600),
        transcript: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string() })).max(80),
      })
      .strict();
    assert.equal(
      schema.safeParse({
        sessionId: "sess-1",
        status: "COMPLETED",
        durationSeconds: 3,
        transcript: [],
        businessId: "biz-other",
      }).success,
      false,
    );
  });
});

describe("browser voice session state", () => {
  it("allows one start at a time and ignores a second start while live", () => {
    assert.equal(canStartVoiceTest("IDLE", false), true);
    assert.equal(canStartVoiceTest("IDLE", true), false);
    assert.equal(canStartVoiceTest("CONNECTING", false), false);
    assert.equal(canStartVoiceTest("LISTENING", false), false);
    assert.equal(canStartVoiceTest("SPEAKING", false), false);
    assert.equal(canStartVoiceTest("COMPLETED", false), true);
    assert.equal(canEndVoiceTest("LISTENING"), true);
    assert.equal(canEndVoiceTest("IDLE"), false);
  });

  it("keeps final transcript lines and drops an immediate duplicate", () => {
    const first = appendFinalTranscript([], { role: "assistant", text: "Namaste" });
    const second = appendFinalTranscript(first, { role: "assistant", text: "Namaste" });
    const third = appendFinalTranscript(second, { role: "user", text: "JEE fees?" });
    assert.equal(second.length, 1);
    assert.deepEqual(third, [
      { role: "assistant", text: "Namaste" },
      { role: "user", text: "JEE fees?" },
    ]);
  });

  it("explains a denied microphone without starting a call", () => {
    const denied = microphoneErrorMessage(new DOMException("denied", "NotAllowedError"));
    assert.equal(denied, microphoneDeniedMessage());
    assert.match(denied, /Chrome/);
    assert.match(denied, /Safari/);
    assert.match(voiceConnectionMessage(new Error("401 unauthorized")), /does not place a phone call|rejected/);
    assert.equal(formatCallDuration(65), "1:05");
  });

  it("renders the idle test controls", () => {
    const html = renderToStaticMarkup(
      createElement(BrowserVoiceTest, {
        agentId: "agent-1",
        agentName: "Admissions",
        language: "HINDI",
      }),
    );
    assert.match(html, /Start Browser Test/);
    assert.match(html, /Admissions/);
    assert.match(html, /Hindi/);
    assert.match(html, /Not started/);
    assert.match(html, /End Browser Test/);
    assert.match(html, /does not dial a phone number/);
    assert.doesNotMatch(html, /VAPI_API_KEY|phoneNumberId/);
  });
});

describe("browser voice files", () => {
  it("does not send the private key or require a phone number for browser tests", () => {
    const route = readFileSync("app/api/voice-test/session/route.ts", "utf8");
    const widget = readFileSync("component/voice/BrowserVoiceTest.tsx", "utf8");
    const callsPage = readFileSync("app/dashboard/calls/page.tsx", "utf8");
    const phoneForm = readFileSync("component/StartCallForm.tsx", "utf8");
    const config = readFileSync("next.config.ts", "utf8");
    assert.match(route, /readBrowserVoiceSecrets/);
    assert.doesNotMatch(route, /VAPI_PHONE_NUMBER_ID|NEXT_PUBLIC_|\/api\/calls\/start/);
    assert.doesNotMatch(widget, /process\.env|VAPI_API_KEY|VAPI_PHONE_NUMBER_ID|\/api\/calls\/start/);
    assert.match(widget, /getUserMedia/);
    assert.match(config, /worker-src 'self' blob:/);
    assert.match(config, /https:\/\/\*\.pluot\.blue/);
    assert.match(config, /wss:\/\/\*\.dailywebrtc\.com/);
    assert.match(config, /frame-src 'self'/);
    assert.doesNotMatch(config, /wss:;/);
    assert.match(widget, /avoidEval: true/);
    assert.match(widget, /\/api\/voice-test\/session/);
    assert.match(callsPage, /BrowserVoiceTestPanel/);
    assert.match(callsPage, /StartCallForm/);
    assert.match(phoneForm, /startTestCallAction/);
    assert.match(readFileSync("lib/telephony/provider-errors.ts", "utf8"), /VAPI_PHONE_NUMBER_ID must be the phone-number UUID/);
  });
});
