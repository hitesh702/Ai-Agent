
export type ConversationOutcome =
  | "INTERESTED"
  | "NOT_INTERESTED"
  | "FOLLOW_UP"
  | "NO_RESPONSE";

export type ConversationAction =
  | "CONTINUE"
  | "ANSWER_QUESTION"
  | "OFFER_HUMAN_FOLLOW_UP"
  | "END_CALL"
  | "MARK_NO_RESPONSE";

export interface ConversationInput {
  customerMessage: string;
  turnCount: number;
  previousOutcome?: ConversationOutcome;
}

export interface ConversationDecision {
  action: ConversationAction;
  outcome?: ConversationOutcome;
  nextInstruction: string;
}

function normalizeMessage(message: string): string {
  return message
    .trim()
    .toLowerCase()
    .replace(/[.!?,।]+$/g, "")
    .replace(/\s+/g, " ");
}

const OPT_OUT_PATTERNS = [
  "do not call",
  "don't call",
  "dont call",
  "stop calling",
  "remove my number",
  "dobara call mat karna",
  "mujhe call mat karna",
  "phone mat karna",
  "number hata do",
];

const NOT_INTERESTED_PATTERNS = [
  "not interested",
  "no interest",
  "interested nahi",
  "nahi chahiye",
  "nahi karna",
  "zarurat nahi",
  "no thanks",
];

const FOLLOW_UP_PATTERNS = [
  "call me later",
  "call later",
  "call tomorrow",
  "baad mein call",
  "baad me call",
  "kal call karna",
  "phir call karna",
  "abhi busy",
  "abhi time nahi",
];

function containsAny(
  message: string,
  patterns: string[],
): boolean {
  return patterns.some((pattern) => message.includes(pattern));
}

export function decideConversation(
  input: ConversationInput,
): ConversationDecision {
  const message = normalizeMessage(input.customerMessage);

  if (!message) {
    return {
      action: "CONTINUE",
      nextInstruction:
        "Politely check whether the customer can hear you. Do not assume interest.",
    };
  }

  if (containsAny(message, OPT_OUT_PATTERNS)) {
    return {
      action: "END_CALL",
      outcome: "NOT_INTERESTED",
      nextInstruction:
        "Apologize briefly, confirm you will respect the request, and end the call. Record the opt-out separately.",
    };
  }

  if (containsAny(message, NOT_INTERESTED_PATTERNS)) {
    return {
      action: "END_CALL",
      outcome: "NOT_INTERESTED",
      nextInstruction:
        "Respect the customer's decision. Do not pressure them. Close the call politely.",
    };
  }

  if (containsAny(message, FOLLOW_UP_PATTERNS)) {
    return {
      action: "OFFER_HUMAN_FOLLOW_UP",
      outcome: "FOLLOW_UP",
      nextInstruction:
        "Ask for a suitable callback time if it is not clear. Do not claim a callback has been scheduled unless the system confirms it.",
    };
  }

  if (input.turnCount >= 20) {
    return {
      action: "END_CALL",
      nextInstruction:
        "The conversation has reached its turn limit. Summarize briefly and end politely.",
    };
  }

  return {
    action: "CONTINUE",
    nextInstruction:
      "Respond to the customer's latest message using approved business knowledge. Ask one relevant question at a time.",
  };
}

export function getConversationOutcome(
  customerMessage: string,
): ConversationOutcome | undefined {
  const decision = decideConversation({
    customerMessage,
    turnCount: 1,
  });

  return decision.outcome;
}
