
import mongoose from "mongoose";
import { productionStartupDatabaseError } from "@/lib/db/database-name";
import { assertIsolatedTestDatabase, databaseNameFromUri } from "@/lib/testing/isolated-mongo";

const globalForMongoose = globalThis as typeof globalThis & {
  mongoosePromise?: Promise<typeof mongoose>;
};

export async function connectMongoDB() {
  if (process.env.NODE_TEST_CONTEXT) {
    assertIsolatedTestDatabase();
  }

  if (!process.env.MONGODB_URI) {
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
