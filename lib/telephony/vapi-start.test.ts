/**
 * Vapi outbound start: configuration checks and provider HTTP responses.
 * Telephony is mocked — these tests do not place a real call.
 * Run: npx tsx --test lib/telephony/vapi-start.test.ts
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { VapiTelephonyProvider } from "./providers/vapi";
import { ProviderStartError } from "./provider-errors";
import type { StartOutboundCallInput } from "./types";
import { savedAssistantCallPreview, VAPI_CALL_WEBHOOK_PATH, VAPI_TOOL_WEBHOOK_PATH, vapiCallServer, vapiPublicUrl } from "./vapi-outbound";
import { presentedCallWebhookToken } from "./sync";
import { appointmentToolToken, buildAppointmentTools } from "@/lib/appointments/agent-tools";
import { callWebhookToken, isValidCallWebhookToken } from "./webhook-auth";
import { decideStoredDuration, periodMinutesFromDurations } from "@/lib/billing/minutes";

const PHONE_UUID = "11111111-1111-4111-8111-111111111111";

const input: StartOutboundCallInput = {
  callId: "call-1",
  customerNumber: "+919876543210",
  customerName: "DEV RATHORE",
  agent: {
    id: "agent-1",
    name: "DEVESH",
    language: "HINGLISH",
    voice: null,
    systemPrompt: null,
    objective: null,
  },
  business: {
    id: "biz-1",
    name: "Academy",
    description: null,
    phone: null,
    address: null,
    timezone: "Asia/Kolkata",
  },
  lead: {
    id: "lead-1",
    name: "DEV RATHORE",
    phone: "9876543210",
    notes: null,
  },
  knowledge: [],
  authorizeDispatch: async () => {},
};

function useEnv(phoneNumberId: string) {
  process.env.VAPI_API_KEY = "test-key";
  process.env.VAPI_PHONE_NUMBER_ID = phoneNumberId;
  delete process.env.VAPI_SERVER_URL;
  delete process.env.APP_URL;
  delete process.env.VAPI_SAVED_ASSISTANT;
  delete process.env.VAPI_ASSISTANT_ID;
  delete process.env.VAPI_WEBHOOK_SECRET;
}

afterEach(() => {
  delete process.env.VAPI_API_KEY;
  delete process.env.VAPI_PHONE_NUMBER_ID;
});

describe("Vapi startOutboundCall", () => {
  it("rejects a non-UUID phone number id before calling Vapi", () => {
    useEnv("not-a-uuid");
    const provider = new VapiTelephonyProvider();
    let called = false;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      called = true;
      throw new Error("fetch should not run");
    }) as typeof fetch;

    try {
      assert.throws(
        () => provider.validateOutboundConfig(),
        (error: unknown) => {
          assert.ok(error instanceof ProviderStartError);
          assert.equal(error.code, "invalid_phone_number_id");
          assert.equal(error.httpStatus, 503);
          assert.equal(error.stage, "configuration");
          assert.match(error.message, /VAPI_PHONE_NUMBER_ID must be the phone-number UUID/);
          assert.equal(error.providerMessage, "phoneNumberId must be a UUID");
          return true;
        },
      );
      assert.equal(called, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("returns the provider call id when Vapi accepts the call", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    provider.validateOutboundConfig();

    const realFetch = globalThis.fetch;
    let sent: { phoneNumberId?: string; customer?: { number?: string } } = {};
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      sent = JSON.parse(init?.body ?? "{}");
      return new Response(JSON.stringify({ id: "vapi-call-1" }), { status: 201 });
    }) as typeof fetch;

    try {
      const result = await provider.startOutboundCall(input);
      assert.deepEqual(result, { providerCallId: "vapi-call-1" });
      assert.equal(sent.phoneNumberId, PHONE_UUID);
      assert.equal(sent.customer?.number, "+919876543210");
      const assistant = (sent as { assistant?: { recordingEnabled?: boolean; artifactPlan?: { recordingEnabled?: boolean; videoRecordingEnabled?: boolean } } }).assistant;
      assert.equal(assistant?.recordingEnabled, false);
      assert.equal(assistant?.artifactPlan?.recordingEnabled, false);
      assert.equal(assistant?.artifactPlan?.videoRecordingEnabled, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("does not call Vapi when the dispatch guard rejects", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ id: "should-not-send" }), { status: 201 });
    }) as typeof fetch;
    try {
      await assert.rejects(
        provider.startOutboundCall({ ...input, authorizeDispatch: undefined }),
        (error: unknown) => error instanceof ProviderStartError && error.code === "dispatch_unauthorized",
      );
      await assert.rejects(
        provider.startOutboundCall({
          ...input,
          authorizeDispatch: async () => {
            throw new Error("suppressed");
          },
        }),
        (error: unknown) => error instanceof Error && error.message === "suppressed",
      );
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("puts the webhook URL on the transient assistant and does not send a credential id", async () => {
    useEnv(PHONE_UUID);
    process.env.APP_URL = "https://smartcall.example";
    process.env.AUTH_SECRET = "test-only-auth-secret";
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    let sent: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      sent = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "vapi-call-server" }), { status: 201 });
    }) as typeof fetch;

    try {
      await provider.startOutboundCall(input);
      assert.equal("assistantId" in sent, false);
      assert.equal("assistantOverrides" in sent, false);
      assert.equal("server" in sent, false);
      const assistant = sent.assistant as {
        server?: { url?: string; credentialId?: string; timeoutSeconds?: number; headers?: Record<string, string> };
        model?: { tools?: Array<{ server?: { url?: string; credentialId?: string } }> };
      };
      assert.equal(assistant.server?.url, "https://smartcall.example/api/webhooks/vapi");
      assert.equal(assistant.server?.timeoutSeconds, 20);
      assert.equal(assistant.server?.credentialId, undefined);
      assert.equal(typeof assistant.server?.headers?.["x-callai-webhook-token"], "string");
      const tools = assistant.model?.tools ?? [];
      assert.ok(tools.length > 0);
      for (const tool of tools) {
        assert.equal(tool.server?.url, "https://smartcall.example/api/webhooks/vapi/tools");
        assert.equal(tool.server?.credentialId, undefined);
      }
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.APP_URL;
      delete process.env.AUTH_SECRET;
    }
  });

  it("does not add an inline server URL when no public base is configured", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    let assistant: { server?: unknown } = {};
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      assistant = JSON.parse(init?.body ?? "{}").assistant;
      return new Response(JSON.stringify({ id: "vapi-call-noserver" }), { status: 201 });
    }) as typeof fetch;

    try {
      await provider.startOutboundCall(input);
      assert.equal(assistant.server, undefined);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("sends recording off even when the caller asks for a recording", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    let assistant: {
      recordingEnabled?: boolean;
      artifactPlan?: { recordingEnabled?: boolean; videoRecordingEnabled?: boolean };
    } = {};
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      assistant = JSON.parse(init?.body ?? "{}").assistant;
      return new Response(JSON.stringify({ id: "vapi-call-2" }), { status: 201 });
    }) as typeof fetch;

    try {
      await provider.startOutboundCall({ ...input, recordingEnabled: true, opening: "This call may be recorded." });
      assert.equal(assistant.recordingEnabled, false);
      assert.equal(assistant.artifactPlan?.recordingEnabled, false);
      assert.equal(assistant.artifactPlan?.videoRecordingEnabled, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("maps Vapi's phoneNumberId validation error without exposing the response body", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          message: ["phoneNumberId must be a UUID"],
          error: "Bad Request",
          statusCode: 400,
          secret: "do-not-leak",
        }),
        { status: 400 },
      )) as typeof fetch;

    try {
      await assert.rejects(provider.startOutboundCall(input), (error: unknown) => {
        assert.ok(error instanceof ProviderStartError);
        assert.equal(error.code, "invalid_phone_number_id");
        assert.equal(error.providerStatus, 400);
        assert.equal(error.stage, "create_call");
        assert.equal(error.providerMessage, "phoneNumberId must be a UUID");
        assert.doesNotMatch(error.message, /do-not-leak/);
        assert.doesNotMatch(error.providerMessage, /do-not-leak/);
        return true;
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("maps authentication, missing number, billing, and destination failures", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const cases = [
      {
        status: 401,
        body: { message: "Invalid API Key. Bearer sk_live_secretvalue" },
        code: "provider_auth",
        hidden: /sk_live_secretvalue/,
      },
      {
        status: 404,
        body: { message: "Couldn't Find Phone Number." },
        code: "phone_number_not_found",
        hidden: /Couldn't Find/,
      },
      {
        status: 402,
        body: { message: "Insufficient credits" },
        code: "provider_billing",
        hidden: /Insufficient/,
      },
      {
        status: 400,
        body: { message: "customer.number must be a valid E.164 number" },
        code: "invalid_destination",
        hidden: /\+?\d{8,}/,
      },
    ] as const;

    const realFetch = globalThis.fetch;
    try {
      for (const item of cases) {
        globalThis.fetch = (async () =>
          new Response(JSON.stringify(item.body), { status: item.status })) as typeof fetch;
        await assert.rejects(provider.startOutboundCall(input), (error: unknown) => {
          assert.ok(error instanceof ProviderStartError);
          assert.equal(error.code, item.code);
          assert.equal(error.providerStatus, item.status);
          assert.doesNotMatch(error.message, item.hidden);
          return true;
        });
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("does not treat a provider error response as a started call", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "phoneNumberId must be a UUID" }), {
        status: 400,
      })) as typeof fetch;

    try {
      await assert.rejects(provider.startOutboundCall(input), ProviderStartError);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("previews a saved assistant call without a server URL or credential id", () => {
    const assistantId = "22222222-2222-4222-8222-222222222222";
    process.env.AUTH_SECRET = "test-only-auth-secret";
    try {
      const token = callWebhookToken("call-1");
      assert.equal(typeof token, "string");
      const preview = savedAssistantCallPreview({
        assistantId,
        phoneNumberId: PHONE_UUID,
        callId: "call-1",
        customerNumber: "+919876543210",
        customerName: "DEV RATHORE",
        callWebhookToken: token as string,
      });
      const serialized = JSON.stringify(preview);
      assert.equal(preview.assistantId, assistantId);
      assert.equal("assistant" in preview, false);
      assert.equal("server" in preview, false);
      assert.equal("credentialId" in preview, false);
      assert.equal(preview.assistantOverrides.metadata.callaiCallId, "call-1");
      assert.equal(preview.assistantOverrides.metadata.callWebhookToken, token);
      assert.equal(preview.assistantOverrides.recordingEnabled, false);
      assert.equal(preview.assistantOverrides.artifactPlan.recordingEnabled, false);
      assert.equal(preview.assistantOverrides.artifactPlan.videoRecordingEnabled, false);
      assert.equal(serialized.includes("credentialId"), false);
      assert.equal(serialized.includes("/api/webhooks/vapi"), false);
      assert.equal(serialized.includes("x-callai-webhook-token"), false);
    } finally {
      delete process.env.AUTH_SECRET;
    }
  });

  it("does not call Vapi when saved assistant configuration is missing or unverified", async () => {
    useEnv(PHONE_UUID);
    const provider = new VapiTelephonyProvider();
    const realFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (() => {
      called = true;
      throw new Error("fetch should not run");
    }) as typeof fetch;
    const assistantId = "22222222-2222-4222-8222-222222222222";

    try {
      process.env.VAPI_SAVED_ASSISTANT = "true";
      delete process.env.VAPI_ASSISTANT_ID;
      await assert.rejects(provider.startOutboundCall(input), (error: unknown) => {
        assert.ok(error instanceof ProviderStartError);
        assert.equal(error.code, "missing_assistant_id");
        assert.equal(error.stage, "configuration");
        return true;
      });

      process.env.VAPI_ASSISTANT_ID = assistantId;
      delete process.env.VAPI_WEBHOOK_SECRET;
      await assert.rejects(provider.startOutboundCall(input), (error: unknown) => {
        assert.ok(error instanceof ProviderStartError);
        assert.equal(error.code, "missing_webhook_secret");
        return true;
      });

      process.env.VAPI_WEBHOOK_SECRET = "local-test-webhook-secret";
      await assert.rejects(provider.startOutboundCall(input), (error: unknown) => {
        assert.ok(error instanceof ProviderStartError);
        assert.equal(error.code, "saved_assistant_unverified");
        assert.doesNotMatch(error.message, /local-test-webhook-secret/);
        assert.doesNotMatch(error.message, new RegExp(assistantId));
        return true;
      });
      assert.equal(called, false);

      process.env.VAPI_SAVED_ASSISTANT = "confirmed";
      delete process.env.AUTH_SECRET;
      await assert.rejects(provider.startOutboundCall(input), (error: unknown) => {
        assert.ok(error instanceof ProviderStartError);
        assert.equal(error.code, "missing_webhook_secret");
        return true;
      });
      assert.equal(called, false);

      process.env.AUTH_SECRET = "test-only-auth-secret";
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        called = true;
        const body = JSON.parse(String(init?.body)) as {
          assistantId?: string;
          server?: unknown;
          credentialId?: unknown;
          assistantOverrides?: {
            recordingEnabled?: boolean;
            metadata?: { callWebhookToken?: string };
          };
        };
        assert.equal(body.assistantId, assistantId);
        assert.equal(body.server, undefined);
        assert.equal(body.credentialId, undefined);
        assert.equal(body.assistantOverrides?.recordingEnabled, false);
        assert.equal(typeof body.assistantOverrides?.metadata?.callWebhookToken, "string");
        assert.notEqual(body.assistantOverrides?.metadata?.callWebhookToken, callWebhookToken("call-other"));
        return new Response(JSON.stringify({ id: "provider-call-1" }), { status: 201 });
      }) as typeof fetch;
      const started = await provider.startOutboundCall(input);
      assert.equal(started.providerCallId, "provider-call-1");
      assert.equal(called, true);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.VAPI_SAVED_ASSISTANT;
      delete process.env.VAPI_ASSISTANT_ID;
      delete process.env.VAPI_WEBHOOK_SECRET;
      delete process.env.AUTH_SECRET;
    }
  });

  it("rejects a token from another call and keeps one billed duration", () => {
    process.env.AUTH_SECRET = "test-only-auth-secret";
    try {
      const tokenA = callWebhookToken("call-a");
      const tokenB = callWebhookToken("call-b");
      assert.equal(typeof tokenA, "string");
      assert.notEqual(tokenA, tokenB);
      assert.equal(isValidCallWebhookToken("call-a", tokenA), true);
      assert.equal(isValidCallWebhookToken("call-b", tokenA), false);
      assert.equal(isValidCallWebhookToken("call-a", null), false);
      assert.equal(isValidCallWebhookToken("call-a", "forged-token"), false);
      const metadata = { call: { metadata: { callWebhookToken: tokenB } } };
      assert.equal(presentedCallWebhookToken("not-the-metadata-token", metadata), "not-the-metadata-token");
      assert.equal(presentedCallWebhookToken("  ", metadata), tokenB);
      assert.equal(presentedCallWebhookToken(null, metadata), tokenB);
      assert.notEqual(appointmentToolToken("call-a"), tokenA);
      assert.equal(isValidCallWebhookToken("call-a", appointmentToolToken("call-a")), false);
      const tools = buildAppointmentTools({ callId: "call-a", serverUrl: "https://smartcall.in/" });
      assert.equal(tools[0]?.server.url, "https://smartcall.in/api/webhooks/vapi/tools");
      assert.equal(JSON.stringify(tools).includes(String(tokenA)), false);
      const server = vapiCallServer("https://smartcall.in/", tokenA);
      assert.equal(server?.url, vapiPublicUrl("https://smartcall.in/", VAPI_CALL_WEBHOOK_PATH));
      assert.equal(server?.url, "https://smartcall.in/api/webhooks/vapi");
      assert.equal(VAPI_TOOL_WEBHOOK_PATH, "/api/webhooks/vapi/tools");
      assert.equal(server?.url.includes("?"), false);
      assert.equal(server?.headers?.["x-callai-webhook-token"], tokenA);
      const first = decideStoredDuration({
        alreadyBilled: false,
        billingFinal: true,
        terminal: true,
        incomingSeconds: 30,
      });
      const duplicate = decideStoredDuration({
        alreadyBilled: true,
        billingFinal: true,
        terminal: true,
        incomingSeconds: 90,
      });
      assert.equal(first.storeSeconds, 30);
      assert.equal(duplicate.storeSeconds, null);
      assert.equal(periodMinutesFromDurations([first.storeSeconds, duplicate.storeSeconds]), 1);
    } finally {
      delete process.env.AUTH_SECRET;
    }
  });
});
