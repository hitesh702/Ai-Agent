
import { NextResponse } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await connectMongoDB();

    return NextResponse.json({
      success: true,
      message: "MongoDB connection successful",
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        message: "MongoDB connection failed. Check server configuration.",
      },
      { status: 503 }
    );
  }
}
