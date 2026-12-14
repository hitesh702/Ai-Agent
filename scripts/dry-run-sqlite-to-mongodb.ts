import "dotenv/config";
import { createRequire } from "node:module";
import mongoose from "mongoose";
import { PRODUCTION_DATABASE_NAME, productionDatabaseRefusal } from "../lib/db/database-name";
import { databaseNameFromUri } from "../lib/testing/isolated-mongo";

// The app resolves @prisma/client to the MongoDB shim. This dry-run still
// reads the SQLite database through the generated client, so it loads that
// package with Node's resolver, which does not use the tsconfig path.
type SqliteRow = { id?: unknown; [key: string]: unknown };
type SqliteDelegate = {
  findMany?: () => Promise<SqliteRow[]>;
  count?: () => Promise<number>;
};
type SqliteClient = {
  $disconnect(): Promise<void>;
  rateLimit: { count(): Promise<number> };
  [model: string]: SqliteDelegate | (() => Promise<void>);
};

const { PrismaClient } = createRequire(import.meta.url)("@prisma/client") as {
  PrismaClient: new () => SqliteClient;
};

const prisma = new PrismaClient();

type Relation = {
  field: string;
  target: string;
  optional?: boolean;
};

const tables = [
  { model: "user", collection: "users", relations: [] },

  {
    model: "business",
    collection: "businesses",
    relations: [{ field: "ownerId", target: "user" }],
  },
  {
    model: "businessKnowledge",
    collection: "business_knowledge",
    relations: [{ field: "businessId", target: "business" }],
  },
  {
    model: "agent",
    collection: "agents",
    relations: [{ field: "businessId", target: "business" }],
  },
  {
    model: "lead",
    collection: "leads",
    relations: [{ field: "businessId", target: "business" }],
  },
  {
    model: "campaign",
    collection: "campaigns",
    relations: [
      { field: "businessId", target: "business" },
      { field: "agentId", target: "agent" },
    ],
  },
  {
    model: "campaignLead",
    collection: "campaign_leads",
    relations: [
      { field: "campaignId", target: "campaign" },
      { field: "leadId", target: "lead" },
    ],
  },
  {
    model: "followUp",
    collection: "follow_ups",
    relations: [
      { field: "businessId", target: "business" },
      { field: "leadId", target: "lead" },
      { field: "agentId", target: "agent", optional: true },
      { field: "callId", target: "call", optional: true },
    ],
  },
  {
    model: "call",
    collection: "calls",
    relations: [
      { field: "businessId", target: "business" },
      { field: "leadId", target: "lead" },
      { field: "agentId", target: "agent" },
      { field: "sourceFollowUpId", target: "followUp", optional: true },
      { field: "campaignLeadId", target: "campaignLead", optional: true },
    ],
  },
  {
    model: "callResult",
    collection: "call_results",
    relations: [{ field: "callId", target: "call" }],
  },
  {
    model: "appointment",
    collection: "appointments",
    relations: [
      { field: "businessId", target: "business" },
      { field: "leadId", target: "lead" },
      { field: "callId", target: "call", optional: true },
      { field: "agentId", target: "agent", optional: true },
    ],
  },
  {
    model: "subscription",
    collection: "subscriptions",
    relations: [{ field: "businessId", target: "business" }],
  },
  {
    model: "billingUsage",
    collection: "billing_usages",
    relations: [{ field: "businessId", target: "business" }],
  },
  {
    model: "privacyAuditEvent",
    collection: "privacy_audit_events",
    relations: [
      { field: "businessId", target: "business" },
      { field: "actorUserId", target: "user", optional: true },
    ],
  },
] as const;

const targetCollections = [
  "users",
  "businesses",
  "business_knowledge",
  "agents",
  "leads",
  "campaigns",
  "campaign_leads",
  "follow_ups",
  "calls",
  "call_results",
  "appointments",
  "subscriptions",
  "billing_usages",
  "privacy_audit_events",
  "rate_limits",
];

async function main() {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is missing from .env");
  }

  let databaseName = "";
  try {
    databaseName = databaseNameFromUri(uri).toLowerCase();
  } catch {
    throw new Error("MONGODB_URI is not a valid MongoDB URL. The dry run did not connect.");
  }
  if (
    !databaseName ||
    databaseName === "callai" ||
    databaseName === PRODUCTION_DATABASE_NAME ||
    productionDatabaseRefusal(databaseName)
  ) {
    throw new Error(
      "The dry run refuses callai, smartcall_production, and test or build database names. It did not connect.",
    );
  }

  console.log("\nCALLAI SQLITE → MONGODB DRY RUN");
  console.log("--------------------------------");
  console.log("SQLite: READ ONLY");
  console.log("MongoDB: READ ONLY");
  console.log("MongoDB writes: DISABLED\n");

  await mongoose.connect(uri);

  const mongoDb = mongoose.connection.db;

  if (!mongoDb) {
    throw new Error("MongoDB database connection is unavailable.");
  }

  const records: Record<string, SqliteRow[]> = {};
  let totalSelected = 0;
  let errors = 0;

  // Read SQLite records.
  for (const table of tables) {
    const delegate = prisma[table.model];
    if (!delegate || typeof delegate === "function" || !delegate.findMany) {
      throw new Error(`SQLite model ${table.model} is not available`);
    }
    const rows = await delegate.findMany();

    records[table.model] = rows;
    totalSelected += rows.length;

    console.log(
      `${table.model}: ${rows.length} source records`
    );

    const ids = new Set<string>();

    for (const row of rows) {
      if (typeof row.id !== "string" || !row.id) {
        console.error(`INVALID ID: ${table.model}`);
        errors++;
        continue;
      }

      if (ids.has(row.id)) {
        console.error(`DUPLICATE ID: ${table.model} / ${row.id}`);
        errors++;
      }

      ids.add(row.id);
    }
  }

  // Check relationships between records.
  console.log("\nCHECKING RELATIONSHIPS");

  for (const table of tables) {
    const rows = records[table.model];

    for (const relation of table.relations as readonly Relation[]) {
      const targetRows = records[relation.target] ?? [];
      const targetIds = new Set(
        targetRows.map((row) => row.id)
      );

      for (const row of rows) {
        const value = row[relation.field];

        if (value === null || value === undefined) {
          if (!relation.optional) {
            console.error(
              `MISSING RELATION: ${table.model}.${relation.field}`
            );
            errors++;
          }
          continue;
        }

        if (!targetIds.has(value)) {
          console.error(
            `BROKEN RELATION: ${table.model}.${relation.field} → ${relation.target}`
          );
          errors++;
        }
      }
    }
  }

  // RateLimit is intentionally excluded from migration.
  const skippedRateLimits = await prisma.rateLimit.count();

  console.log("\nCHECKING MONGODB TARGET COLLECTIONS");

  let targetDocuments = 0;

  for (const name of targetCollections) {
    const count = await mongoDb
      .collection(name)
      .countDocuments();

    targetDocuments += count;

    console.log(`${name}: ${count} documents`);

    if (count > 0) {
      console.error(
        `TARGET NOT EMPTY: ${name} contains ${count} documents`
      );
      errors++;
    }
  }

  console.log("\nDRY RUN SUMMARY");
  console.log("--------------------------------");
  console.log(`SQLite records selected: ${totalSelected}`);
  console.log(`RateLimit records skipped: ${skippedRateLimits}`);
  console.log(`MongoDB existing documents: ${targetDocuments}`);
  console.log(`Validation errors: ${errors}`);
  console.log("--------------------------------");

  if (errors > 0) {
    console.error("\nDRY RUN FAILED.");
    process.exitCode = 1;
    return;
  }

  console.log("\nDRY RUN PASSED.");
  console.log("No MongoDB documents inserted or changed.");
  console.log("Actual migration has NOT been started.");
}

main()
  .catch((error) => {
    console.error("\nDRY RUN ERROR:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await mongoose.disconnect();
  });
