import {
  ApiError,
  handleApiError,
  jsonOk,
  parseId,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { leadUpdateSchema } from "@/lib/api/schemas";
import { setLeadConsent } from "@/lib/privacy/opt-out";
import { assertPhoneChangeAllowed, preservePhoneSuppression } from "@/lib/privacy/phone-identity";
import { hasBlockingSuppression } from "@/lib/privacy/opt-out-request";
import { ConsentStatus } from "@prisma/client";
import { withPrivateRecording } from "@/lib/calls/recording";
import { prisma } from "@/lib/db";
import {
  cancelActiveFollowUpsForLead,
  scheduleManualFollowUp,
} from "@/lib/followups/create";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();

    const lead = await prisma.lead.findFirst({
      where: { id, businessId: business.id },
      include: {
        calls: {
          orderBy: { createdAt: "desc" },
          include: {
            agent: { select: { id: true, name: true } },
            result: true,
          },
        },
      },
    });
    if (!lead) throw new ApiError(404, "Lead not found");
    return jsonOk({ ...lead, calls: lead.calls.map(withPrivateRecording) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { session, business } = await requireApiBusiness();
    const body = await parseJsonBody(request, leadUpdateSchema);

    const existing = await prisma.lead.findFirst({
      where: { id, businessId: business.id },
    });
    if (!existing) throw new ApiError(404, "Lead not found");

    const { followUpAt, followUpNote, followUpReminder, consentStatus, consentVersion, consentSource, ...rest } = body;
    let current = existing;
    if (consentStatus) {
      if (consentStatus === "GRANTED" && !consentVersion) {
        throw new ApiError(400, "Consent version is required when consent is granted.");
      }
      await setLeadConsent({
        businessId: business.id,
        leadId: existing.id,
        actorUserId: session.userId,
        status: ConsentStatus[consentStatus],
        source: consentSource,
        version: consentVersion,
      });
      current = await prisma.lead.findFirstOrThrow({
        where: { id: existing.id, businessId: business.id },
      });
    }
    const leadPatch = { ...rest };
    if (typeof leadPatch.phone === "string") {
      await assertPhoneChangeAllowed(business.id, current.phone, leadPatch.phone);
    }
    if (current.doNotCall && leadPatch.status && leadPatch.status !== "NOT_INTERESTED") {
      delete leadPatch.status;
    }

    if (followUpAt === null) {
      await cancelActiveFollowUpsForLead({
        businessId: business.id,
        leadId: existing.id,
        reason: "Cleared via lead update",
      });
      const updated = await prisma.lead.update({
        where: { id: existing.id },
        data: {
          ...leadPatch,
          followUpRequired: false,
          followUpAt: null,
          ...(followUpNote !== undefined ? { followUpNote } : {}),
          ...(followUpReminder !== undefined ? { followUpReminder } : {}),
        },
      });
      return jsonOk(updated);
    }

    if (typeof followUpAt === "string" && followUpAt) {
      const scheduled = new Date(followUpAt);
      if (Number.isNaN(scheduled.getTime())) {
        throw new ApiError(400, "Invalid followUpAt");
      }
      if (
        current.doNotCall ||
        current.status === "NOT_INTERESTED" ||
        leadPatch.status === "NOT_INTERESTED"
      ) {
        throw new ApiError(
          400,
          "Cannot schedule follow-up for an opted-out lead",
        );
      }

      await scheduleManualFollowUp({
        businessId: business.id,
        leadId: existing.id,
        scheduledAt: scheduled,
        note: followUpNote ?? current.followUpNote,
        reminder: followUpReminder ?? current.followUpReminder,
      });

      if (Object.keys(leadPatch).length > 0) {
        const patched = await prisma.lead.update({
          where: { id: existing.id },
          data: leadPatch,
        });
        return jsonOk(patched);
      }

      const updated = await prisma.lead.findUniqueOrThrow({
        where: { id: existing.id },
      });
      return jsonOk(updated);
    }

    if (
      leadPatch.status === "NOT_INTERESTED" &&
      current.status !== "NOT_INTERESTED"
    ) {
      await cancelActiveFollowUpsForLead({
        businessId: business.id,
        leadId: existing.id,
        reason: "Lead marked not interested",
      });
    }

    const updated = await prisma.lead.update({
      where: { id: existing.id },
      data: {
        ...leadPatch,
        ...(followUpNote !== undefined ? { followUpNote } : {}),
        ...(followUpReminder !== undefined ? { followUpReminder } : {}),
      },
    });

    return jsonOk(updated);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();

    const existing = await prisma.lead.findFirst({
      where: { id, businessId: business.id },
    });
    if (!existing) throw new ApiError(404, "Lead not found");
    if (existing.doNotCall || (await hasBlockingSuppression(business.id, existing.id))) {
      await preservePhoneSuppression(prisma, {
        businessId: business.id,
        leadId: existing.id,
        phone: existing.phone,
      });
    }

    await prisma.lead.delete({ where: { id: existing.id } });
    return jsonOk({ deleted: true, id: existing.id });
  } catch (error) {
    return handleApiError(error);
  }
}
