"use server";

import { headers } from "next/headers";
import { ApiError } from "@/lib/api/errors";
import { contactInboxEmail } from "@/lib/email/templates";
import { deliverEmail, supportInbox } from "@/lib/email/notify";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/request";

export type ContactState = { error?: string; sent?: boolean };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function submitContactAction(
  _prev: ContactState,
  formData: FormData,
): Promise<ContactState> {
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const subject = String(formData.get("subject") ?? "").trim();
  const message = String(formData.get("message") ?? "").trim();
  if (name.length < 2 || name.length > 120) return { error: "Enter your name." };
  if (!EMAIL.test(email) || email.length > 200) return { error: "Enter a valid email." };
  if (subject.length < 2 || subject.length > 140) return { error: "Choose a subject." };
  if (message.length < 10 || message.length > 4000) return { error: "Write a message of at least 10 characters." };

  const ip = getClientIp(await headers());
  try {
    if (ip) await enforceRateLimit(RATE_LIMITS.contactByIp, ip);
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message };
    throw error;
  }

  const mail = contactInboxEmail({ name, email, subject, message });
  const result = await deliverEmail({
    kind: "contact",
    to: supportInbox(),
    ...mail,
  });
  if (result !== "sent") {
    return { error: "The message could not be sent yet. Email is not configured on this server." };
  }
  return { sent: true };
}
