import { buildAgentSystemPrompt, type AgentPromptInput } from "@/lib/agents/prompt";

export type BrowserTestAgent = AgentPromptInput["agent"];
export type BrowserTestBusiness = AgentPromptInput["business"];
export type BrowserTestKnowledge = AgentPromptInput["knowledge"];

const MAX_BROWSER_SECONDS = 600;

/**
 * Greeting for a browser test. Uses the agent's saved language.
 * This is not an outbound call, so it does not claim an enquiry was made.
 */
export function buildBrowserGreeting(language: string, businessName: string): string {
  if (language === "ENGLISH") {
    return `Hello! I'm the AI assistant for ${businessName}. This is a browser voice test. How can I help you today?`;
  }
  if (language === "HINDI") {
    return `Namaste! Main ${businessName} ka AI assistant hoon. Ye browser voice test hai. Main aapki kya madad kar sakta hoon?`;
  }
  return `Namaste! Main ${businessName} ka AI assistant hoon. Ye browser voice test hai. Bataiye, main aapki kya help kar sakta hoon?`;
}

export function buildBrowserTestAssistant(input: {
  agent: BrowserTestAgent;
  business: BrowserTestBusiness;
  knowledge: BrowserTestKnowledge;
}) {
  const systemPrompt = [
    buildAgentSystemPrompt({
      agent: input.agent,
      business: input.business,
      knowledge: input.knowledge,
      lead: {
        id: "browser-test",
        name: "Browser test user",
        phone: "Not applicable",
        notes: "Browser voice test. This is not a real customer enquiry and must not become a phone call.",
      },
    }),
    "",
    "BROWSER TEST OVERRIDES:",
    "- This is a browser voice test, NOT an outbound phone call.",
    "- Never claim that the user submitted an enquiry or that you called them.",
    "- Do not ask for or collect a real phone number.",
    "- Do not say you are dialing, ringing, or transferring to a phone.",
    "- Greet the user naturally and answer questions using approved business knowledge.",
    "- If the user asks not to be contacted, acknowledge it and end the test. Do not create appointments, follow-ups, or CRM records.",
  ].join("\n");

  return {
    name: `${input.agent.name} - Browser Test`,
    firstMessage: buildBrowserGreeting(input.agent.language, input.business.name),
    firstMessageMode: "assistant-speaks-first" as const,
    model: {
      provider: "openai" as const,
      model: "gpt-4o",
      temperature: 0.35,
      messages: [{ role: "system" as const, content: systemPrompt }],
    },
    voice: {
      provider: "11labs" as const,
      voiceId: input.agent.voice || "sarah",
    },
    interruptionsEnabled: true,
    maxDurationSeconds: MAX_BROWSER_SECONDS,
    backgroundSound: "off" as const,
    metadata: {
      channel: "browser-test",
      businessId: input.business.id,
      agentId: input.agent.id,
    },
  };
}
