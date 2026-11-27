
import "dotenv/config";
import Razorpay from "razorpay";

async function verifyPlans() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  const starterId = process.env.RAZORPAY_STARTER_PLAN_ID;
  const growthId = process.env.RAZORPAY_GROWTH_PLAN_ID;

  if (!keyId || !keySecret || !starterId || !growthId) {
    console.error("FAILED: Missing Razorpay environment variables.");
    process.exitCode = 1;
    return;
  }

  const razorpay = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });

  try {
    const plans = [
      { name: "STARTER", id: starterId, expected: 299900 },
      { name: "GROWTH", id: growthId, expected: 699900 },
    ];

    for (const plan of plans) {
      const result = await razorpay.plans.fetch(plan.id);

      const amount = Number(result.item.amount);
      const currency = String(result.item.currency);

      console.log(`\n${plan.name} PLAN`);
      console.log("Plan exists: YES");
      console.log("Amount:", amount / 100, currency);
      console.log("Expected amount:", plan.expected / 100, "INR");

      if (amount !== plan.expected || currency !== "INR") {
        throw new Error(`${plan.name} plan amount or currency mismatch`);
      }
    }

    console.log("\nSUCCESS: Both Razorpay plans verified.");
  } catch (error: unknown) {
    const err = error as {
      statusCode?: number;
      error?: { description?: string };
      message?: string;
    };

    console.error("\nPLAN VERIFICATION FAILED");
    console.error("Status:", err.statusCode);
    console.error("Message:", err.error?.description ?? err.message);
    process.exitCode = 1;
  }
}

verifyPlans();
