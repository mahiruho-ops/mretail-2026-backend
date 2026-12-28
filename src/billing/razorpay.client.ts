import { BadGatewayException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AppEnv } from "../config/env";

export type RazorpayOrder = { id: string; amount: number; currency: string; status: string };

@Injectable()
export class RazorpayClient {
  private readonly logger = new Logger(RazorpayClient.name);
  readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;
  private readonly apiBase: string;

  constructor(config: ConfigService<AppEnv, true>) {
    this.keyId = config.get("RAZORPAY_KEY_ID", { infer: true });
    this.keySecret = config.get("RAZORPAY_KEY_SECRET", { infer: true });
    this.webhookSecret = config.get("RAZORPAY_WEBHOOK_SECRET", { infer: true });
    this.apiBase = config.get("RAZORPAY_API_BASE", { infer: true });
  }

  isConfigured(): boolean {
    return this.keyId !== "" && this.keySecret !== "";
  }

  webhookConfigured(): boolean {
    return this.webhookSecret !== "";
  }

  async createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<RazorpayOrder> {
    let response: Response;
    try {
      response = await fetch(`${this.apiBase}/orders`, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString("base64")}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ amount: input.amountPaise, currency: "INR", receipt: input.receipt, notes: input.notes }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      this.logger.warn(`Razorpay order request failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadGatewayException("Could not reach the payment gateway; try again");
    }
    const body = (await response.json().catch(() => null)) as Partial<RazorpayOrder> & { error?: { description?: string } } | null;
    if (!response.ok || !body?.id) {
      this.logger.warn(`Razorpay order refused (${response.status}): ${body?.error?.description ?? "no description"}`);
      throw new BadGatewayException("The payment gateway refused the order; try again");
    }
    return { id: body.id, amount: Number(body.amount), currency: String(body.currency), status: String(body.status) };
  }

  checkoutSignatureValid(razorpayOrderId: string, razorpayPaymentId: string, signature: string): boolean {
    return this.keySecret !== "" && sameHex(hmac(this.keySecret, `${razorpayOrderId}|${razorpayPaymentId}`), signature);
  }

  webhookSignatureValid(rawBody: Buffer, signature: string): boolean {
    return this.webhookSecret !== "" && sameHex(hmac(this.webhookSecret, rawBody), signature);
  }
}

function hmac(secret: string, data: string | Buffer): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function sameHex(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(actual.trim().toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}
