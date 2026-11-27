
import mongoose from "mongoose";

const globalForMongoose = globalThis as typeof globalThis & {
  mongoosePromise?: Promise<typeof mongoose>;
};

export async function connectMongoDB() {
  if (!process.env.MONGODB_URI) {
    await import("dotenv/config");
  }

  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error(
      "MONGODB_URI is missing. Add it to your .env file."
    );
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }

  if (!globalForMongoose.mongoosePromise) {
    globalForMongoose.mongoosePromise = mongoose.connect(uri);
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
