import { PrismaClientKnownRequestError } from "@prisma/client/runtime/library";
import mongoose, { type ClientSession, type Model } from "mongoose";
import { createId } from "@/lib/models/ids";
import { MODEL_MAP, type ModelName } from "@/lib/models/mongoose";
import { connectMongoDB } from "@/lib/mongodb";

/** A required multi-document transaction cannot be started on this MongoDB topology. */
export class TransactionUnavailableError extends Error {
  override name = "TransactionUnavailableError";
  constructor(message = "Database transactions are temporarily unavailable", { cause }: { cause?: unknown } = {}) {
    super(message, { cause });
  }
}

function unsupportedTransaction(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return /replica set|Transaction numbers are only allowed|does not support transactions/i.test(message);
}

async function assertTransactionTopology() {
  const db = mongoose.connection.db;
  if (!db) throw new TransactionUnavailableError("Database transactions are temporarily unavailable");
  try {
    const hello = await db.admin().command({ hello: 1 });
    if (!hello.setName && hello.msg !== "isdbgrid") {
      throw new TransactionUnavailableError("Database transactions require a replica set");
    }
  } catch (error) {
    if (error instanceof TransactionUnavailableError) throw error;
    // Network/server errors are intentionally preserved for normal retry handling.
    throw error;
  }
}

type Plain = Record<string, unknown>;
type Where = Record<string, unknown>;
type QueryArgs = {
  where?: Where;
  data?: Plain | Plain[];
  select?: Record<string, unknown>;
  include?: Record<string, unknown>;
  orderBy?: unknown;
  take?: number;
  skip?: number;
  create?: Plain;
  update?: Plain;
};

type Relation = {
  card: "one" | "many";
  from: string;
  toModel: ModelName;
  to: string;
};

const OPERATORS = new Set([
  "equals",
  "in",
  "notIn",
  "lt",
  "lte",
  "gt",
  "gte",
  "not",
  "contains",
  "startsWith",
  "endsWith",
  "mode",
]);

const RELATIONS: Record<ModelName, Record<string, Relation>> = {
  user: {
    businesses: { card: "many", from: "id", toModel: "business", to: "ownerId" },
  },
  business: {
    owner: { card: "one", from: "ownerId", toModel: "user", to: "id" },
    knowledge: { card: "many", from: "id", toModel: "businessKnowledge", to: "businessId" },
    agents: { card: "many", from: "id", toModel: "agent", to: "businessId" },
    leads: { card: "many", from: "id", toModel: "lead", to: "businessId" },
    calls: { card: "many", from: "id", toModel: "call", to: "businessId" },
    appointments: { card: "many", from: "id", toModel: "appointment", to: "businessId" },
    campaigns: { card: "many", from: "id", toModel: "campaign", to: "businessId" },
    subscriptions: { card: "many", from: "id", toModel: "subscription", to: "businessId" },
    followUps: { card: "many", from: "id", toModel: "followUp", to: "businessId" },
    billingUsage: { card: "many", from: "id", toModel: "billingUsage", to: "businessId" },
  },
  businessKnowledge: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
  },
  agent: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
    calls: { card: "many", from: "id", toModel: "call", to: "agentId" },
    campaigns: { card: "many", from: "id", toModel: "campaign", to: "agentId" },
    followUps: { card: "many", from: "id", toModel: "followUp", to: "agentId" },
    appointments: { card: "many", from: "id", toModel: "appointment", to: "agentId" },
  },
  lead: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
    calls: { card: "many", from: "id", toModel: "call", to: "leadId" },
    appointments: { card: "many", from: "id", toModel: "appointment", to: "leadId" },
    campaignLeads: { card: "many", from: "id", toModel: "campaignLead", to: "leadId" },
    followUps: { card: "many", from: "id", toModel: "followUp", to: "leadId" },
  },
  call: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
    lead: { card: "one", from: "leadId", toModel: "lead", to: "id" },
    agent: { card: "one", from: "agentId", toModel: "agent", to: "id" },
    result: { card: "one", from: "id", toModel: "callResult", to: "callId" },
    appointments: { card: "many", from: "id", toModel: "appointment", to: "callId" },
    followUpsAsSource: { card: "many", from: "id", toModel: "followUp", to: "callId" },
    sourceFollowUp: { card: "one", from: "sourceFollowUpId", toModel: "followUp", to: "id" },
    campaignLead: { card: "one", from: "campaignLeadId", toModel: "campaignLead", to: "id" },
  },
  callResult: {
    call: { card: "one", from: "callId", toModel: "call", to: "id" },
  },
  appointment: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
    lead: { card: "one", from: "leadId", toModel: "lead", to: "id" },
    call: { card: "one", from: "callId", toModel: "call", to: "id" },
    agent: { card: "one", from: "agentId", toModel: "agent", to: "id" },
  },
  campaign: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
    agent: { card: "one", from: "agentId", toModel: "agent", to: "id" },
    leads: { card: "many", from: "id", toModel: "campaignLead", to: "campaignId" },
  },
  campaignLead: {
    campaign: { card: "one", from: "campaignId", toModel: "campaign", to: "id" },
    lead: { card: "one", from: "leadId", toModel: "lead", to: "id" },
    calls: { card: "many", from: "id", toModel: "call", to: "campaignLeadId" },
  },
  followUp: {
    business: { card: "one", from: "businessId", toModel: "business", to: "id" },
    lead: { card: "one", from: "leadId", toModel: "lead", to: "id" },
    agent: { card: "one", from: "agentId", toModel: "agent", to: "id" },
    sourceCall: { card: "one", from: "callId", toModel: "call", to: "id" },
    outboundCalls: { card: "many", from: "id", toModel: "call", to: "sourceFollowUpId" },
  },
   subscription: {
    business: {
      card: "one",
      from: "businessId",
      toModel: "business",
      to: "id",
    },
  },
  razorpayWebhookEvent: {},
  billingUsage: {
    business: {
      card: "one",
      from: "businessId",
      toModel: "business",
      to: "id",
    },
  },
  rateLimit: {},
  privacyAuditEvent: {},
  optOutRequest: {},
  phoneSuppression: {},
  recordingDeletion: {},
};
const COMPOUND_UNIQUE: Partial<Record<ModelName, string[][]>> = {
  call: [["provider", "providerCallId"]],
  campaignLead: [["campaignId", "leadId"]],
  billingUsage: [["businessId", "periodStart", "periodEnd"]],
};

const CASCADES: Partial<
  Record<ModelName, { action: "cascade" | "setNull"; model: ModelName; field: string }[]>
> = {
  user: [{ action: "cascade", model: "business", field: "ownerId" }],
  business: [
    { action: "cascade", model: "businessKnowledge", field: "businessId" },
    { action: "cascade", model: "agent", field: "businessId" },
    { action: "cascade", model: "lead", field: "businessId" },
    { action: "cascade", model: "call", field: "businessId" },
    { action: "cascade", model: "appointment", field: "businessId" },
    { action: "cascade", model: "campaign", field: "businessId" },
    { action: "cascade", model: "followUp", field: "businessId" },
    { action: "cascade", model: "subscription", field: "businessId" },
    { action: "cascade", model: "billingUsage", field: "businessId" },
    { action: "cascade", model: "optOutRequest", field: "businessId" },
    { action: "cascade", model: "phoneSuppression", field: "businessId" },
  ],
  agent: [
    { action: "cascade", model: "call", field: "agentId" },
    { action: "cascade", model: "campaign", field: "agentId" },
    { action: "setNull", model: "followUp", field: "agentId" },
    { action: "setNull", model: "appointment", field: "agentId" },
  ],
  lead: [
    { action: "cascade", model: "call", field: "leadId" },
    { action: "cascade", model: "appointment", field: "leadId" },
    { action: "cascade", model: "campaignLead", field: "leadId" },
    { action: "cascade", model: "followUp", field: "leadId" },
  ],
  call: [
    { action: "cascade", model: "callResult", field: "callId" },
    { action: "setNull", model: "appointment", field: "callId" },
    { action: "setNull", model: "followUp", field: "callId" },
  ],
  campaign: [{ action: "cascade", model: "campaignLead", field: "campaignId" }],
  campaignLead: [{ action: "setNull", model: "call", field: "campaignLeadId" }],
  followUp: [{ action: "setNull", model: "call", field: "sourceFollowUpId" }],
};

function modelOf(name: ModelName): Model<Plain> {
  return MODEL_MAP[name] as Model<Plain>;
}

function notFound(model: string) {
  return new PrismaClientKnownRequestError(`No ${model} found`, {
    code: "P2025",
    clientVersion: "mongoose",
  });
}

function uniqueError(model: string) {
  return new PrismaClientKnownRequestError(`Unique constraint failed on ${model}`, {
    code: "P2002",
    clientVersion: "mongoose",
    meta: { modelName: model },
  });
}

function isDuplicate(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: number; codeName?: string; writeErrors?: { code?: number }[] };
  return (
    candidate.code === 11000 ||
    candidate.codeName === "DuplicateKey" ||
    Boolean(candidate.writeErrors?.some((entry) => entry.code === 11000))
  );
}

function isNullSentinel(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const label = String(value);
  return label === "Prisma.DbNull" || label === "Prisma.JsonNull" || label === "Prisma.AnyNull";
}

function mongoField(model: ModelName, field: string) {
  if (field === "id" || (model === "rateLimit" && field === "key")) return "_id";
  return field;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Date) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => OPERATORS.has(key));
}

function withSession<T extends { session(session: ClientSession): T }>(query: T, session: ClientSession | null) {
  return session ? query.session(session) : query;
}

function toPlain(model: ModelName, doc: Plain | null | undefined): Plain | null {
  if (!doc) return null;
  const source = typeof (doc as { toObject?: () => Plain }).toObject === "function"
    ? (doc as { toObject: () => Plain }).toObject()
    : doc;
  const { _id, __v: _mongooseVersion, id: _ignored, ...rest } = source;
  void _mongooseVersion;
  void _ignored;
  if (model === "rateLimit") return { ...rest, key: _id };
  if (model === "appointment") return { ...rest, slotKey: rest.slotKey ?? null, id: _id };
  return { ...rest, id: _id };
}

function expandWhere(model: ModelName, where: Where | undefined): Where {
  if (!where) return {};
  const expanded: Where = { ...where };
  const combos = COMPOUND_UNIQUE[model] ?? [];
  for (const [key, value] of Object.entries(expanded)) {
    if (!key.includes("_") || !value || typeof value !== "object" || Array.isArray(value) || value instanceof Date) {
      continue;
    }
    const fields = Object.keys(value as object);
    const matched = combos.some(
      (combo) => combo.length === fields.length && combo.every((field) => fields.includes(field)),
    );
    if (matched) {
      delete expanded[key];
      Object.assign(expanded, value);
    }
  }
  return expanded;
}

function stringClause(ops: Record<string, unknown>) {
  const hasString =
    typeof ops.contains === "string" || typeof ops.startsWith === "string" || typeof ops.endsWith === "string";
  if (!hasString) return null;
  const contains = typeof ops.contains === "string" ? escapeRegex(ops.contains) : "";
  const starts = typeof ops.startsWith === "string" ? escapeRegex(ops.startsWith) : "";
  const ends = typeof ops.endsWith === "string" ? escapeRegex(ops.endsWith) : "";
  let pattern = contains;
  if (typeof ops.startsWith === "string" && typeof ops.endsWith === "string") pattern = `^${starts}[\\s\\S]*${ends}$`;
  else if (typeof ops.startsWith === "string" && typeof ops.contains === "string") pattern = `^${starts}[\\s\\S]*${contains}`;
  else if (typeof ops.contains === "string" && typeof ops.endsWith === "string") pattern = `${contains}[\\s\\S]*${ends}$`;
  else if (typeof ops.startsWith === "string") pattern = `^${starts}`;
  else if (typeof ops.endsWith === "string") pattern = `${ends}$`;
  const options = ops.mode === "insensitive" ? "i" : "";
  return { $regex: pattern, ...(options ? { $options: options } : {}) };
}

function scalarClause(model: ModelName, field: string, value: unknown): Where {
  const mongo = mongoField(model, field);
  if (!isOperatorObject(value)) return { [mongo]: isNullSentinel(value) ? null : value };

  if ("not" in value && isOperatorObject(value.not)) {
    return { $nor: [scalarClause(model, field, value.not)] };
  }

  const clause: Record<string, unknown> = {};
  if ("equals" in value) clause.$eq = isNullSentinel(value.equals) ? null : value.equals;
  if ("in" in value) clause.$in = value.in;
  if ("notIn" in value) clause.$nin = value.notIn;
  if ("lt" in value) clause.$lt = value.lt;
  if ("lte" in value) clause.$lte = value.lte;
  if ("gt" in value) clause.$gt = value.gt;
  if ("gte" in value) clause.$gte = value.gte;
  if ("not" in value) clause.$ne = isNullSentinel(value.not) ? null : value.not;
  const text = stringClause(value);
  if (text) Object.assign(clause, text);
  return { [mongo]: clause };
}

async function matchingIds(model: ModelName, where: Where, session: ClientSession | null) {
  const filter = await buildFilter(model, where, session);
  const docs = await withSession(modelOf(model).find(filter).select("_id"), session).lean();
  return docs.map((doc) => doc._id);
}

async function relationClause(model: ModelName, key: string, value: unknown, session: ClientSession | null) {
  const relation = RELATIONS[model][key];
  const modes = relationModes(relation, value);
  const parts = [];
  for (const mode of modes) parts.push(await relationMode(model, relation, mode, session));
  return parts.length === 1 ? parts[0] : { $and: parts };
}

function relationModes(relation: Relation, value: unknown) {
  if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) {
    const flags = Object.keys(value).filter((key) => ["some", "every", "none", "is", "isNot"].includes(key));
    if (flags.length) {
      return flags.map((flag) => ({ kind: flag, where: (value as Where)[flag] as Where }));
    }
  }
  return [{ kind: relation.card === "many" ? "some" : "is", where: (value ?? {}) as Where }];
}

async function relationMode(
  model: ModelName,
  relation: Relation,
  mode: { kind: string; where: Where },
  session: ClientSession | null,
): Promise<Where> {
  if (mode.kind === "every") {
    return relationMode(model, relation, { kind: "none", where: { NOT: mode.where } }, session);
  }

  if (mode.kind === "is" || mode.kind === "isNot") {
    const ids = await matchingIds(relation.toModel, mode.where ?? {}, session);
    const field = mongoField(model, relation.from);
    return { [field]: { [mode.kind === "is" ? "$in" : "$nin"]: ids } };
  }

  const filter = await buildFilter(relation.toModel, mode.where ?? {}, session);
  const docs = await withSession(modelOf(relation.toModel).find(filter).select(relation.to), session).lean();
  const ids = docs.map((doc) => doc[relation.to]).filter((id) => id != null);
  return { _id: { [mode.kind === "none" ? "$nin" : "$in"]: ids } };
}

async function buildFilter(model: ModelName, where: Where | undefined, session: ClientSession | null): Promise<Where> {
  const expanded = expandWhere(model, where);
  const parts: Where[] = [];
  for (const [key, value] of Object.entries(expanded)) {
    if (value === undefined) continue;
    if (key === "AND" || key === "OR" || key === "NOT") {
      const list = Array.isArray(value) ? value : [value];
      // A MongoDB session cannot run operations concurrently. Relation filters
      // inside a transaction must use that session one at a time.
      const built: Where[] = [];
      if (session) {
        for (const entry of list) built.push(await buildFilter(model, entry as Where, session));
      } else {
        built.push(...(await Promise.all(list.map((entry) => buildFilter(model, entry as Where, null)))));
      }
      if (key === "OR" && built.length === 0) parts.push({ _id: { $in: [] } });
      else if (key === "AND") parts.push({ $and: built.length ? built : [{}] });
      else if (key === "OR") parts.push({ $or: built });
      else parts.push({ $nor: built });
      continue;
    }
    if (RELATIONS[model][key]) parts.push(await relationClause(model, key, value, session));
    else parts.push(scalarClause(model, key, value));
  }
  if (parts.length === 0) return {};
  if (parts.length === 1) return parts[0];
  return { $and: parts };
}

type OrderSpec = {
  field: string;
  direction: "asc" | "desc";
  relation: boolean;
  nestedField?: string;
};

function orderSpecs(model: ModelName, orderBy: unknown): OrderSpec[] {
  const list = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  const specs: OrderSpec[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    for (const [field, direction] of Object.entries(entry as Record<string, unknown>)) {
      if (direction && typeof direction === "object") {
        const [nestedField, nestedDirection] = Object.entries(direction as Record<string, unknown>)[0] ?? [];
        specs.push({
          field,
          direction: nestedDirection === "desc" ? "desc" : "asc",
          relation: true,
          nestedField,
        });
      } else {
        specs.push({
          field,
          direction: direction === "desc" ? "desc" : "asc",
          relation: Boolean(RELATIONS[model][field]),
        });
      }
    }
  }
  return specs;
}

function mongoSort(model: ModelName, orderBy: unknown): Record<string, 1 | -1> | null {
  const specs = orderSpecs(model, orderBy);
  if (!specs.length || specs.some((spec) => spec.relation)) return null;
  const sort: Record<string, 1 | -1> = {};
  for (const spec of specs) {
    sort[mongoField(model, spec.field)] = spec.direction === "desc" ? -1 : 1;
  }
  return sort;
}

function oneRecord(data: Plain | Plain[] | undefined): Plain {
  if (!data || Array.isArray(data)) return {};
  return data;
}

function compareValues(left: unknown, right: unknown) {
  if (left == null && right == null) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime();
  if (left > right) return 1;
  if (left < right) return -1;
  return 0;
}

function parentKey(relation: Relation, doc: Plain) {
  return doc[relation.from === "id" ? "id" : relation.from];
}

function childKey(relation: Relation, doc: Plain) {
  return doc[relation.to === "id" ? "id" : relation.to];
}

function project(doc: Plain, select: Record<string, unknown>) {
  const selected: Plain = {};
  for (const [key, enabled] of Object.entries(select)) {
    if (enabled) selected[key] = doc[key];
  }
  return selected;
}

function relationInclude(model: ModelName, args: QueryArgs) {
  const include: Record<string, unknown> = { ...(args.include ?? {}) };
  for (const [key, value] of Object.entries(args.select ?? {})) {
    if (key === "_count" || RELATIONS[model][key]) include[key] = value;
  }
  return include;
}

async function attachCounts(model: ModelName, docs: Plain[], spec: unknown, session: ClientSession | null) {
  const select = (spec as { select?: Record<string, unknown> } | undefined)?.select ?? {};
  const counts = docs.map(() => ({} as Record<string, number>));
  for (const [name, enabled] of Object.entries(select)) {
    if (!enabled) continue;
    const relation = RELATIONS[model][name];
    const ids = docs.map((doc) => doc.id).filter((id) => id != null);
    const aggregate = modelOf(relation.toModel).aggregate([
      { $match: { [relation.to]: { $in: ids } } },
      { $group: { _id: `$${relation.to}`, n: { $sum: 1 } } },
    ]);
    const rows = await (session ? aggregate.session(session) : aggregate);
    const totals = new Map(rows.map((row) => [String(row._id), row.n as number]));
    docs.forEach((doc, index) => {
      counts[index][name] = totals.get(String(doc.id)) ?? 0;
    });
  }
  docs.forEach((doc, index) => {
    doc._count = counts[index];
  });
}

async function attachRelation(
  docs: Plain[],
  key: string,
  relation: Relation,
  spec: unknown,
  session: ClientSession | null,
) {
  const nested = spec && typeof spec === "object" ? (spec as QueryArgs) : {};
  const linkField = relation.to === "id" ? "id" : relation.to;
  let select = nested.select;
  const strip: string[] = [];
  if (select && !select[linkField]) {
    select = { ...select, [linkField]: true };
    strip.push(linkField);
  }

  const wanted = docs.map((doc) => parentKey(relation, doc)).filter((value) => value != null);
  if (!wanted.length) {
    for (const doc of docs) doc[key] = relation.card === "many" ? [] : null;
    return;
  }

  const linkWhere =
    relation.card === "one" && relation.to === "id"
      ? { id: { in: wanted } }
      : { [relation.to]: { in: wanted } };
  const related = await findMany(
    relation.toModel,
    {
      where: nested.where ? { AND: [linkWhere, nested.where] } : linkWhere,
      orderBy: nested.orderBy,
      select,
      include: nested.include,
    },
    session,
  );

  const buckets = new Map<string, Plain[]>();
  for (const child of related) {
    const bucketKey = String(childKey(relation, child));
    const visible = strip.length ? { ...child } : child;
    for (const field of strip) delete visible[field];
    const list = buckets.get(bucketKey) ?? [];
    list.push(visible);
    buckets.set(bucketKey, list);
  }

  for (const doc of docs) {
    const list = buckets.get(String(parentKey(relation, doc))) ?? [];
    if (relation.card === "many") {
      const skip = nested.skip ?? 0;
      doc[key] = nested.take == null ? list.slice(skip) : list.slice(skip, skip + nested.take);
    } else {
      doc[key] = list[0] ?? null;
    }
  }
}

async function applyRelations(model: ModelName, docs: Plain[], args: QueryArgs, session: ClientSession | null) {
  const include = relationInclude(model, args);
  for (const [key, spec] of Object.entries(include)) {
    if (!spec) continue;
    if (key === "_count") {
      await attachCounts(model, docs, spec, session);
      continue;
    }
    const relation = RELATIONS[model][key];
    if (!relation) throw new Error(`Unknown relation ${model}.${key}`);
    await attachRelation(docs, key, relation, spec, session);
  }
}

async function sortInMemory(model: ModelName, docs: Plain[], orderBy: unknown, session: ClientSession | null) {
  const specs = orderSpecs(model, orderBy);
  for (const spec of specs) {
    if (!spec.relation || docs.every((doc) => doc[spec.field] != null || doc[spec.field] === null)) continue;
    const relation = RELATIONS[model][spec.field];
    await attachRelation(
      docs.filter((doc) => doc[spec.field] == null),
      spec.field,
      relation,
      spec.nestedField ? { select: { [spec.nestedField]: true, id: true } } : true,
      session,
    );
  }
  return [...docs].sort((left, right) => {
    for (const spec of specs) {
      const leftValue = spec.relation ? (left[spec.field] as Plain | null)?.[spec.nestedField ?? "id"] : left[spec.field];
      const rightValue = spec.relation
        ? (right[spec.field] as Plain | null)?.[spec.nestedField ?? "id"]
        : right[spec.field];
      const compared = compareValues(leftValue, rightValue);
      if (compared !== 0) return spec.direction === "desc" ? -compared : compared;
    }
    return 0;
  });
}

async function findMany(model: ModelName, args: QueryArgs = {}, session: ClientSession | null = null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  const memoryOrder = orderSpecs(model, args.orderBy).some((spec) => spec.relation);
  let query = modelOf(model).find(filter);
  if (!memoryOrder) {
    const sort = mongoSort(model, args.orderBy);
    if (sort) query = query.sort(sort);
    if (args.skip) query = query.skip(args.skip);
    if (args.take != null) query = query.limit(args.take);
  }
  const raw = await withSession(query, session).lean();
  let docs = raw.map((doc) => toPlain(model, doc)).filter((doc): doc is Plain => doc !== null);
  await applyRelations(model, docs, args, session);
  if (memoryOrder) {
    docs = await sortInMemory(model, docs, args.orderBy, session);
    const skip = args.skip ?? 0;
    docs = args.take == null ? docs.slice(skip) : docs.slice(skip, skip + args.take);
  }
  return args.select ? docs.map((doc) => project(doc, args.select!)) : docs;
}

async function findFirst(model: ModelName, args: QueryArgs = {}, session: ClientSession | null = null) {
  const [row] = await findMany(model, { ...args, take: 1 }, session);
  return row ?? null;
}

async function requireRow(row: Plain | null, model: ModelName) {
  if (!row) throw notFound(model);
  return row;
}

function writeData(model: ModelName, data: Plain) {
  const set: Plain = {};
  const inc: Record<string, number> = {};
  const unset: Record<string, ""> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    const field = mongoField(model, key);
    if (model === "appointment" && field === "slotKey" && (value === null || isNullSentinel(value))) {
      unset[field] = "";
      continue;
    }
    if (isNullSentinel(value)) {
      set[field] = null;
      continue;
    }
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !(value instanceof Date) &&
      ["increment", "decrement", "set"].some((name) => name in (value as object))
    ) {
      const operation = value as { increment?: number; decrement?: number; set?: unknown };
      if (typeof operation.increment === "number") inc[field] = operation.increment;
      else if (typeof operation.decrement === "number") inc[field] = -operation.decrement;
      else set[field] = isNullSentinel(operation.set) ? null : operation.set;
      continue;
    }
    set[field] = value;
  }
  return { set, inc, unset };
}

function mongoUpdate(written: ReturnType<typeof writeData>) {
  const update: Plain = {};
  if (Object.keys(written.set).length) update.$set = written.set;
  if (Object.keys(written.inc).length) update.$inc = written.inc;
  if (Object.keys(written.unset).length) update.$unset = written.unset;
  return update;
}

async function shapeOne(model: ModelName, doc: Plain, args: QueryArgs, session: ClientSession | null) {
  await applyRelations(model, [doc], args, session);
  return args.select ? project(doc, args.select) : doc;
}

function nestedCreates(model: ModelName, data: Plain) {
  const scalars: Plain = {};
  const nested: { relation: Relation; rows: Plain[] }[] = [];
  for (const [key, value] of Object.entries(data)) {
    const relation = RELATIONS[model][key];
    const create = relation && value && typeof value === "object" && !Array.isArray(value)
      ? (value as { create?: Plain | Plain[] }).create
      : undefined;
    if (relation && create) {
      nested.push({ relation, rows: Array.isArray(create) ? create : [create] });
      continue;
    }
    scalars[key] = value;
  }
  return { scalars, nested };
}

async function create(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  await connectMongoDB();
  const { scalars, nested } = nestedCreates(model, oneRecord(args.data));
  const written = writeData(model, scalars);
  if (model !== "rateLimit" && !written.set._id) written.set._id = createId();
  try {
    const [doc] = await modelOf(model).create([written.set], session ? { session } : undefined);
    const plain = toPlain(model, doc.toObject())!;
    for (const entry of nested) {
      const parentId = plain[entry.relation.from === "id" ? "id" : entry.relation.from];
      for (const row of entry.rows) {
        await create(entry.relation.toModel, { data: { ...row, [entry.relation.to]: parentId } }, session);
      }
    }
    return shapeOne(model, plain, args, session);
  } catch (error) {
    if (isDuplicate(error)) throw uniqueError(model);
    throw error;
  }
}

async function createMany(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  await connectMongoDB();
  const rows = Array.isArray(args.data) ? args.data : [];
  if (!rows.length) return { count: 0 };
  const docs = rows.map((row) => {
    const written = writeData(model, row);
    if (!written.set._id) written.set._id = createId();
    return written.set;
  });
  try {
    const created = await modelOf(model).insertMany(docs, session ? { session, ordered: true } : { ordered: true });
    return { count: created.length };
  } catch (error) {
    if (isDuplicate(error)) throw uniqueError(model);
    throw error;
  }
}

async function update(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  const existing = await withSession(modelOf(model).findOne(filter).select("_id"), session).lean();
  if (!existing) throw notFound(model);
  const updateDoc = mongoUpdate(writeData(model, oneRecord(args.data)));
  try {
    if (Object.keys(updateDoc).length) {
      await withSession(
        modelOf(model).updateOne({ _id: existing._id }, updateDoc, { overwriteImmutable: true }),
        session,
      );
    }
  } catch (error) {
    if (isDuplicate(error)) throw uniqueError(model);
    throw error;
  }
  const fresh = await withSession(modelOf(model).findById(existing._id), session).lean();
  return shapeOne(model, toPlain(model, fresh)!, args, session);
}

async function updateMany(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  const updateDoc = mongoUpdate(writeData(model, oneRecord(args.data)));
  if (!Object.keys(updateDoc).length) {
    return { count: await withSession(modelOf(model).countDocuments(filter), session) };
  }
  try {
    const result = await withSession(
      modelOf(model).updateMany(filter, updateDoc, { overwriteImmutable: true }),
      session,
    );
    return { count: result.matchedCount };
  } catch (error) {
    if (isDuplicate(error)) throw uniqueError(model);
    throw error;
  }
}

async function upsert(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  const existing = await findFirst(model, { where: args.where }, session);
  if (existing) return update(model, { where: args.where, data: args.update, select: args.select, include: args.include }, session);
  try {
    return await create(model, { data: args.create, select: args.select, include: args.include }, session);
  } catch (error) {
    if (error instanceof PrismaClientKnownRequestError && error.code === "P2002") {
      return update(model, { where: args.where, data: args.update, select: args.select, include: args.include }, session);
    }
    throw error;
  }
}

async function cascade(model: ModelName, ids: unknown[], session: ClientSession | null) {
  if (!ids.length) return;
  for (const rule of CASCADES[model] ?? []) {
    if (rule.action === "setNull") {
      await withSession(
        modelOf(rule.model).updateMany({ [rule.field]: { $in: ids } }, { $set: { [rule.field]: null } }),
        session,
      );
      continue;
    }
    const children = await withSession(
      modelOf(rule.model).find({ [rule.field]: { $in: ids } }).select("_id"),
      session,
    ).lean();
    await removeIds(rule.model, children.map((child) => child._id), session);
  }
}

async function removeIds(model: ModelName, ids: unknown[], session: ClientSession | null) {
  if (!ids.length) return;
  await cascade(model, ids, session);
  await withSession(modelOf(model).deleteMany({ _id: { $in: ids } }), session);
}

async function deleteOne(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  const existing = await withSession(modelOf(model).findOne(filter), session).lean();
  if (!existing) throw notFound(model);
  const plain = toPlain(model, existing)!;
  await removeIds(model, [existing._id], session);
  return shapeOne(model, plain, args, session);
}

async function deleteMany(model: ModelName, args: QueryArgs, session: ClientSession | null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  const existing = await withSession(modelOf(model).find(filter).select("_id"), session).lean();
  await removeIds(model, existing.map((doc) => doc._id), session);
  return { count: existing.length };
}

async function count(model: ModelName, args: QueryArgs = {}, session: ClientSession | null = null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  return withSession(modelOf(model).countDocuments(filter), session);
}

async function aggregate(model: ModelName, args: QueryArgs & Record<string, Record<string, unknown> | undefined>, session: ClientSession | null) {
  await connectMongoDB();
  const filter = await buildFilter(model, args.where, session);
  const group: { _id: null; [alias: string]: null | { $sum: string | number } | { $avg: string } | { $min: string } | { $max: string } } = { _id: null };
  const shape: Record<string, Record<string, string>> = {};
  const operators: Record<string, string> = { _sum: "$sum", _avg: "$avg", _min: "$min", _max: "$max" };
  for (const [name, mongo] of Object.entries(operators)) {
    const fields = args[name];
    if (!fields) continue;
    shape[name] = {};
    for (const [field, enabled] of Object.entries(fields)) {
      if (!enabled) continue;
      const alias = `${name}_${field}`;
      const path = `$${field}`;
      if (mongo === "$sum") group[alias] = { $sum: path };
      else if (mongo === "$avg") group[alias] = { $avg: path };
      else if (mongo === "$min") group[alias] = { $min: path };
      else group[alias] = { $max: path };
      shape[name][field] = alias;
    }
  }
  if (args._count) {
    shape._count = {};
    for (const [field, enabled] of Object.entries(args._count)) {
      if (!enabled) continue;
      const alias = `_count_${field}`;
      group[alias] = { $sum: 1 };
      shape._count[field] = alias;
    }
  }
  const pipeline = modelOf(model).aggregate([{ $match: filter }, { $group: group }]);
  const [row] = await (session ? pipeline.session(session) : pipeline);
  const result: Record<string, Record<string, unknown>> = {};
  for (const [name, fields] of Object.entries(shape)) {
    result[name] = {};
    for (const [field, alias] of Object.entries(fields)) result[name][field] = row ? (row[alias] ?? null) : null;
  }
  return result;
}

class Delegate {
  constructor(
    private readonly model: ModelName,
    private readonly session: ClientSession | null,
  ) {}

  findMany(args?: QueryArgs) {
    return findMany(this.model, args, this.session);
  }
  findFirst(args?: QueryArgs) {
    return findFirst(this.model, args, this.session);
  }
  findFirstOrThrow(args?: QueryArgs) {
    return findFirst(this.model, args, this.session).then((row) => requireRow(row, this.model));
  }
  findUnique(args?: QueryArgs) {
    return findFirst(this.model, args, this.session);
  }
  findUniqueOrThrow(args?: QueryArgs) {
    return findFirst(this.model, args, this.session).then((row) => requireRow(row, this.model));
  }
  create(args: QueryArgs) {
    return create(this.model, args, this.session);
  }
  createMany(args: QueryArgs) {
    return createMany(this.model, args, this.session);
  }
  update(args: QueryArgs) {
    return update(this.model, args, this.session);
  }
  updateMany(args: QueryArgs) {
    return updateMany(this.model, args, this.session);
  }
  upsert(args: QueryArgs) {
    return upsert(this.model, args, this.session);
  }
  delete(args: QueryArgs) {
    return deleteOne(this.model, args, this.session);
  }
  deleteMany(args?: QueryArgs) {
    return deleteMany(this.model, args ?? {}, this.session);
  }
  count(args?: QueryArgs) {
    return count(this.model, args, this.session);
  }
  aggregate(args: QueryArgs & Record<string, Record<string, unknown> | undefined>) {
    return aggregate(this.model, args, this.session);
  }
}

export class MongoPrisma {
  private readonly delegates = new Map<ModelName, Delegate>();

  constructor(private readonly session: ClientSession | null) {}

  /** The MongoDB session when this client is running inside a transaction. */
  get dbSession() {
    return this.session;
  }

  private delegate(name: ModelName) {
    let found = this.delegates.get(name);
    if (!found) {
      found = new Delegate(name, this.session);
      this.delegates.set(name, found);
    }
    return found;
  }

  get user() { return this.delegate("user"); }
  get business() { return this.delegate("business"); }
  get businessKnowledge() { return this.delegate("businessKnowledge"); }
  get agent() { return this.delegate("agent"); }
  get lead() { return this.delegate("lead"); }
  get call() { return this.delegate("call"); }
  get callResult() { return this.delegate("callResult"); }
  get appointment() { return this.delegate("appointment"); }
  get campaign() { return this.delegate("campaign"); }
  get campaignLead() { return this.delegate("campaignLead"); }
  get followUp() { return this.delegate("followUp"); }
  get subscription() { return this.delegate("subscription"); }
    get razorpayWebhookEvent() {return this.delegate("razorpayWebhookEvent");}
  get billingUsage() { return this.delegate("billingUsage"); }
  get rateLimit() { return this.delegate("rateLimit"); }
  get privacyAuditEvent() { return this.delegate("privacyAuditEvent"); }
  get optOutRequest() { return this.delegate("optOutRequest"); }
  get phoneSuppression() { return this.delegate("phoneSuppression"); }
  get recordingDeletion() { return this.delegate("recordingDeletion"); }

  async $transaction<T>(input: (tx: MongoPrisma) => Promise<T>): Promise<T> {
    if (typeof input !== "function") {
      throw new TypeError("Array-form transactions are not supported; use an async transaction callback");
    }
    if (this.session) return input(this);
    await connectMongoDB();
    await assertTransactionTopology();
    const session = await mongoose.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await input(new MongoPrisma(session));
      });
      return result;
    } catch (error) {
      if (unsupportedTransaction(error)) {
        throw new TransactionUnavailableError("Database transactions are unavailable", { cause: error });
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async $disconnect() {
    const globalState = globalThis as { mongoosePromise?: Promise<unknown> };
    globalState.mongoosePromise = undefined;
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }
}
