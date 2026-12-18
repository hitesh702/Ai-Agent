export type WhatsAppTemplate = "followup" | "appointment";

export type WhatsAppConfig =
  | { enabled: false; reason: "disabled" | "not_configured" }
  | {
      enabled: true;
      accessToken: string;
      phoneNumberId: string;
      appSecret: string;
      templates: Record<WhatsAppTemplate, string>;
    };

const TEMPLATE_NAME = /^[a-z0-9_]+$/;

function required(name: string) {
  const value = process.env[name]?.trim() ?? "";
  return value || null;
}

/** Off unless WHATSAPP_ENABLED is exactly true and every official credential is set. */
export function readWhatsAppConfig(): WhatsAppConfig {
  if (process.env.SMARTCALL_SMOKE === "1" || process.env.WHATSAPP_ENABLED !== "true") {
    return { enabled: false, reason: "disabled" };
  }
  const accessToken = required("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = required("WHATSAPP_PHONE_NUMBER_ID");
  const businessAccountId = required("WHATSAPP_BUSINESS_ACCOUNT_ID");
  const appSecret = required("WHATSAPP_APP_SECRET");
  const followup = required("WHATSAPP_TEMPLATE_FOLLOWUP");
  const appointment = required("WHATSAPP_TEMPLATE_APPOINTMENT");
  if (
    !accessToken ||
    !phoneNumberId ||
    !businessAccountId ||
    !appSecret ||
    !followup ||
    !appointment ||
    !TEMPLATE_NAME.test(followup) ||
    !TEMPLATE_NAME.test(appointment)
  ) {
    return { enabled: false, reason: "not_configured" };
  }
  return {
    enabled: true,
    accessToken,
    phoneNumberId,
    appSecret,
    templates: { followup, appointment },
  };
}
