
import { NextRequest, NextResponse } from "next/server";
import { decideConversation } from "@/lib/ai/conversation-logic";

export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });
  }

  const message = request.nextUrl.searchParams.get("message") ?? "";
  const turnCount = Number(
    request.nextUrl.searchParams.get("turnCount") ?? "1",
  );

  if (!message.trim()) {
    return NextResponse.json(
      {
        success: false,
        error: "Please provide a customer message.",
        example: "/api/ai/conversation-test?message=I%20am%20interested",
      },
      { status: 400 },
    );
  }

  if (!Number.isInteger(turnCount) || turnCount < 0) {
    return NextResponse.json(
      { success: false, error: "turnCount must be a non-negative integer." },
      { status: 400 },
    );
  }

  const decision = decideConversation({
    customerMessage: message,
    turnCount,
  });

  return NextResponse.json({
    success: true,
    input: { message, turnCount },
    result: decision,
  });
}
