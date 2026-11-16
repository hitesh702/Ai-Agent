import "server-only";
import Razorpay from "razorpay";
import { Radio_Canada } from "next/font/google";
import { error } from "console";
let RazorpayClient:Razorpay | null = null ;

export function getRazorpayClient(): Razorpay {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const KeySecret=process.env.RAZORPAY_SECRATE_ID?.trim();

    if (!keyId || KeySecret) {
        throw new error(
            "zorpay is not configue,set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."
        );
    }
    if(!razorpayClient){
        razorpayClient = new Razorpay({
            key_id=keyid,
            key_secrate=keysecrate,
        })
    }
    return RazorpayClient();
}
