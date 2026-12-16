import { ConsentStatus, LeadStatus } from "@prisma/client";
import { ApiError, handleApiError, jsonError, jsonOk } from "@/lib/api/http";
import { ensureUsageHoldIndexes, reserveLeadSlots, type CapacityHold } from "@/lib/billing/capacity";
import { runInTransaction } from "@/lib/db";
import { describeError, securityLog } from "@/lib/security/log";
import {
  CSV_IMPORT_MAX_BYTES,
  CsvImportError,
  planCsvImport,
  type CsvImportIssue,
  type CsvImportRow,
} from "./csv-import";
import { classifyPhone, suppressedCanonicalPhones } from "@/lib/privacy/phone-identity";

export const CSV_IMPORT_FAILED_MESSAGE =
  "Unable to import CSV. Please check the file and try again.";

export type CsvImportResult = {
  confirmed: boolean;
  totalRows: number;
  readyToImport: number;
  imported: number;
  skipped: number;
  invalid: number;
  duplicates: number;
  issues: CsvImportIssue[];
  validLeads: CsvImportRow[];
};

type CsvUpload = { text: string; confirm: boolean };

async function readCsvUpload(request: Request): Promise<CsvUpload> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "Please choose a CSV file to upload.");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError(400, "Please choose a CSV file to upload.");
  }
  if (!file.name.toLowerCase().endsWith(".csv")) {
    throw new ApiError(400, "Only .csv files are supported.");
  }
  if (file.size === 0) {
    throw new ApiError(400, "CSV file is empty. Add a header row and at least one lead.");
  }
  if (file.size > CSV_IMPORT_MAX_BYTES) {
    throw new ApiError(400, "CSV file is too large. The limit is 1 MB per upload.");
  }

  return { text: await file.text(), confirm: form.get("confirm") === "true" };
}

/**
 * Validates the CSV against this business's leads only.
 * Without `confirm` nothing is written. With `confirm` the valid rows are
 * saved as NEW leads. This never places calls or creates campaigns.
 */
export async function importCsvLeads(
  businessId: string,
  text: string,
  confirm: boolean,
): Promise<CsvImportResult> {
  // Only the hold from the attempt that commits may be counted as used.
  // A driver retry aborts the previous attempt, including its reservation.
  // A box keeps the assignment visible to TypeScript across the callback.
  const pending: { hold: CapacityHold | null } = { hold: null };
  await ensureUsageHoldIndexes();
  try {
    const result = await runInTransaction(async (tx) => {
      pending.hold = null;
      const existing = await tx.lead.findMany({
        where: { businessId },
        select: { phone: true },
      });
      const phones: string[] = [];
      for (const lead of existing) {
        if (lead && typeof lead === "object" && "phone" in lead && typeof lead.phone === "string") {
          phones.push(lead.phone);
        }
      }

      let plan;
      try {
        plan = planCsvImport(text, phones);
      } catch (error) {
        if (error instanceof CsvImportError) throw new ApiError(400, error.message);
        throw error;
      }

      let imported = 0;
      if (confirm && plan.valid.length > 0) {
        const blocked = await suppressedCanonicalPhones(businessId, plan.valid.map((row) => row.phone));
        const now = new Date();
        pending.hold = await reserveLeadSlots(businessId, plan.valid.length, tx.dbSession);
        const created = await tx.lead.createMany({
          data: plan.valid.map((row) => {
            const classified = classifyPhone(row.phone);
            const canonical = classified.kind === "invalid" ? row.phone : classified.canonical;
            const suppressed = classified.kind !== "invalid" && blocked.has(classified.canonical);
            return {
              businessId,
              name: row.name,
              phone: canonical,
              email: row.email,
              source: "CSV Import",
              status: suppressed ? LeadStatus.NOT_INTERESTED : LeadStatus.NEW,
              ...(suppressed
                ? {
                    doNotCall: true,
                    optedOutAt: now,
                    optOutReason: "Phone number is opted out",
                    consentStatus: ConsentStatus.WITHDRAWN,
                    consentAt: now,
                    consentSource: "phone_suppression",
                    followUpRequired: false,
                    followUpAt: null,
                  }
                : {}),
            };
          }),
        });
        imported = created.count;
        if (imported !== plan.valid.length) {
          throw new Error("CSV import inserted a different number of leads than it reserved");
        }
      }

      return {
        confirmed: confirm,
        totalRows: plan.totalRows,
        readyToImport: plan.valid.length,
        imported,
        skipped: plan.skipped,
        invalid: plan.invalid,
        duplicates: plan.duplicates,
        issues: plan.issues,
        validLeads: plan.valid,
      };
    });
    await pending.hold?.release(true);
    pending.hold = null;
    return result;
  } catch (error) {
    await pending.hold?.release(false);
    throw error;
  }
}

export async function handleCsvImportRequest(
  request: Request,
  getBusinessId: () => Promise<string>,
): Promise<Response> {
  try {
    const businessId = await getBusinessId();
    const { text, confirm } = await readCsvUpload(request);
    return jsonOk(await importCsvLeads(businessId, text, confirm));
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error);
    securityLog("error", "server.error", { action: "leadsImport", error: describeError(error) });
    return jsonError(500, CSV_IMPORT_FAILED_MESSAGE);
  }
}
