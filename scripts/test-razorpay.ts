
import "dotenv/config";
import Razorpay from "razorpay";

async function testRazorpay() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    console.error("FAILED: Razorpay credentials missing.");
    process.exitCode = 1;
    return;
  }

  try {
    const razorpay = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });

    await razorpay.plans.all({ count: 1 });

    console.log("SUCCESS: Razorpay authentication working.");

    console.log(
      "Mode:",
      keyId.startsWith("rzp_test_")
        ? "TEST"
        : keyId.startsWith("rzp_live_")
          ? "LIVE"
          : "UNKNOWN"
    );
  } catch (error: unknown) {
    const err = error as {
      message?: string;
      statusCode?: number;
      error?: {
        code?: string;
        description?: string;
        source?: string;
      };
      code?: string;
      cause?: unknown;
    };

    console.error("RAZORPAY TEST FAILED");
    console.error("Message:", err.message);
    console.error("Status Code:", err.statusCode);
    console.error("Error Code:", err.error?.code);
    console.error("Description:", err.error?.description);
    console.error("Source:", err.error?.source);
    console.error("SDK Error Code:", err.code);
    console.error("Cause:", err.cause);

    process.exitCode = 1;
  }
}

testRazorpay();
