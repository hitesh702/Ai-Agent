"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { loginBodySchema, registerBodySchema } from "@/lib/api/schemas";
import { loginWithPassword, logoutCurrentUser, registerAccount } from "@/lib/auth/service";
import { getClientIp } from "@/lib/security/request";

export type AuthActionState = {
  error?: string;
  success?: boolean;
};

function actionError(error: unknown): AuthActionState {
  if (error instanceof ApiError) return { error: error.message };
  throw error;
}

export async function registerAction(
  _prev: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = registerBodySchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    businessName: formData.get("businessName"),
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  try {
    await registerAccount({ ...parsed.data, ip: getClientIp(await headers()) });
  } catch (error) {
    return actionError(error);
  }

  redirect("/onboarding/business");
}

export async function loginAction(
  _prev: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = loginBodySchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  let needsDetails: boolean;
  try {
    const { business } = await loginWithPassword({
      ...parsed.data,
      ip: getClientIp(await headers()),
    });
    needsDetails = !business.phone && !business.address && !business.description;
  } catch (error) {
    return actionError(error);
  }

  redirect(needsDetails ? "/onboarding/business" : "/dashboard");
}

export async function logoutAction(): Promise<void> {
  await logoutCurrentUser();
  redirect("/login");
}
