"use server";

import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { requireApiBusiness } from "@/lib/api/http";
import { deleteOwnedBusiness } from "@/lib/privacy/deletion";

export type DeletionActionState = { error?: string };

export async function deleteBusinessAction(
  _prev: DeletionActionState,
  formData: FormData,
): Promise<DeletionActionState> {
  if (formData.get("confirm") !== "on") {
    return { error: "Confirm that you understand this deletion." };
  }
  const password = String(formData.get("password") ?? "");
  const confirmName = String(formData.get("confirmName") ?? "");
  try {
    const { session, business } = await requireApiBusiness();
    await deleteOwnedBusiness({
      businessId: business.id,
      userId: session.userId,
      password,
      confirmName,
    });
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message };
    throw error;
  }
  redirect("/login");
}
