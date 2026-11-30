import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { env } from "../../config/env";
import { PayMongoService } from "./paymongo.service";

type PayMongoEvent = {
  data?: {
    attributes?: {
      type?: string;
      livemode?: boolean;
      data?: {
        id?: string;
        attributes?: {
          reference_number?: string;
          payment_intent?: { id?: string };
          payments?: Array<{ id?: string; attributes?: { status?: string } }>;
        };
      };
    };
  };
};

function verifyPayMongoSignature(rawBody: Buffer, signatureHeader: string, livemode: boolean) {
  const parts = signatureHeader.split(",").reduce<Record<string, string>>((result, part) => {
    const [key, value] = part.split("=");
    if (key && value) result[key.trim()] = value.trim();
    return result;
  }, {});
  const timestamp = parts.t;
  const receivedSignature = livemode ? parts.li : parts.te;
  const secret = env.PAYMONGO_WEBHOOK_SECRET;
  if (!timestamp || !/^\d+$/.test(timestamp) || !receivedSignature || !/^[a-f\d]+$/i.test(receivedSignature) || !secret) return false;
  // Reject stale signed requests to limit replay of captured webhook payloads.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody.toString("utf8")}`).digest();
  const received = Buffer.from(receivedSignature, "hex");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function handlePayMongoWebhook(req: Request, res: Response): Promise<void> {
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ success: false, message: "Invalid webhook body." });
    return;
  }
  const signature = req.header("Paymongo-Signature");
  if (!signature) {
    res.status(401).json({ success: false, message: "Missing PayMongo signature." });
    return;
  }
  let event: PayMongoEvent;
  try {
    event = JSON.parse(req.body.toString("utf8")) as PayMongoEvent;
  } catch {
    res.status(400).json({ success: false, message: "Invalid webhook JSON." });
    return;
  }
  const attributes = event.data?.attributes;
  if (typeof attributes?.livemode !== "boolean" || !verifyPayMongoSignature(req.body, signature, attributes.livemode)) {
    res.status(401).json({ success: false, message: "Invalid PayMongo signature." });
    return;
  }

  const eventType = attributes.type ?? "";
  // Hosted Checkout's trusted completion event contains the Checkout Session.
  // A failed payment attempt is retryable and is not proof that the session is terminal.
  if (eventType !== "checkout_session.payment.paid") {
    res.status(200).json({ received: true, ignored: true });
    return;
  }
  const session = attributes.data;
  const sessionId = session?.id;
  const referenceNumber = session?.attributes?.reference_number;
  if (!sessionId || !referenceNumber) {
    res.status(400).json({ success: false, message: "Incomplete payment event." });
    return;
  }

  const isPaid = session?.attributes?.payments?.some((p) => p.attributes?.status === "paid");
  if (!isPaid) {
    res.status(200).json({ received: true, ignored: true });
    return;
  }

  try {
    const result = await PayMongoService.confirmPaidCheckoutSession({
      sessionId,
      referenceNumber,
      paymentIntentId: session?.attributes?.payment_intent?.id ?? null,
      rawPayload: JSON.parse(req.body.toString("utf8")),
    });
    res.status(200).json({
      received: true,
      processed: result.processed,
      duplicate: result.duplicate,
    });
  } catch (error) {
    console.error("[PayMongo Webhook] Processing error:", error);
    res.status(500).json({ received: true, processed: false });
  }
}
