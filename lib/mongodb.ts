
import mongoose from "mongoose";
import { databaseNameFromUri, isolatedRuntimeDatabaseError, productionStartupDatabaseError } from "@/lib/db/database-name";

const globalForMongoose = globalThis as typeof globalThis & {
  mongoosePromise?: Promise<typeof mongoose>;
};

export async function connectMongoDB() {
  if (process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test" || process.env.SMARTCALL_WORKER) {
    if (globalForMongoose.mongoosePromise) throw new Error("Unexpected cached MongoDB connection");
    const { verifyConnection } = await import("@/lib/testing/isolated-mongo");
    await verifyConnection(mongoose.connection);
    return mongoose;
  }

  if (process.env.SMARTCALL_SMOKE === "1") {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Isolated runtime cannot start in production");
    }
    const smokeError = isolatedRuntimeDatabaseError(process.env.MONGODB_URI?.trim() ?? "", "smoke");
    if (smokeError) throw new Error(smokeError);
  } else if (!process.env.MONGODB_URI) {
    await import("dotenv/config");
  }

  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error(
      "MONGODB_URI is missing. Add it to your .env file."
    );
  }

  if (process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
    let databaseName = "";
    try {
      databaseName = databaseNameFromUri(uri);
    } catch {
      throw new Error("MONGODB_URI must be a valid MongoDB URL in production");
    }
    if (productionStartupDatabaseError(databaseName)) {
      throw new Error("MONGODB_URI must use the fresh production database smartcall_production");
    }
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }

  if (!globalForMongoose.mongoosePromise) {
    globalForMongoose.mongoosePromise = mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10_000,
      maxPoolSize: 10,
      autoIndex: true,
    });
  }

  try {
    return await globalForMongoose.mongoosePromise;
  } catch (error: unknown) {
    globalForMongoose.mongoosePromise = undefined;
    console.error("MongoDB connection failed.");
    if (error instanceof Error) {
      error.message = "MongoDB connection failed.";
    }
    throw error;
  }
}
