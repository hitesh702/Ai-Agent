"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { forgotPasswordBodySchema, loginBodySchema, registerBodySchema, resetPasswordBodySchema } from "@/lib/api/schemas";
import { requestPasswordReset, resetPasswordWithToken } from "@/lib/auth/password-reset";
import { loginWithPassword, logoutCurrentUser, registerAccount } from "@/lib/auth/service";
import { getClientIp } from "@/lib/security/request";

export type AuthActionState = {
  error?: string;
  success?: boolean;
  message?: string;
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
    acceptTerms: formData.get("acceptTerms") === "on",
    acceptPrivacy: formData.get("acceptPrivacy") === "on",
    marketingConsent: formData.get("marketingConsent") === "on",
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

export async function forgotPasswordAction(
  _prev: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = forgotPasswordBodySchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Enter a valid email" };
  }

  try {
    const result = await requestPasswordReset({
      email: parsed.data.email,
      ip: getClientIp(await headers()),
    });
    return { success: true, message: result.message };
  } catch (error) {
    return actionError(error);
  }
}

export async function resetPasswordAction(
  _prev: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = resetPasswordBodySchema.safeParse({
    token: formData.get("token"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the form and try again" };
  }

  try {
    await resetPasswordWithToken({
      token: parsed.data.token,
      password: parsed.data.password,
      ip: getClientIp(await headers()),
    });
  } catch (error) {
    return actionError(error);
  }

  redirect("/login?reset=1");
}

export async function logoutAction(): Promise<void> {
  await logoutCurrentUser();
  redirect("/login");
}
