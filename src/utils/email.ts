import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import nodemailer from "nodemailer";
import { env } from "../config/env";
import { AppError } from "./AppError";

export type OtpEmailPurpose = "login" | "registration";

const OTP_EMAIL_COPY: Record<
    OtpEmailPurpose,
    {
        label: string;
        badge: string;
        subject: string;
        heading: string;
        intro: string;
        actionNote: string;
    }
> = {
    login: {
        label: "Login verification",
        badge: "LOGIN SECURITY",
        subject: "BizzyQCU Login Verification Code",
        heading: "BizzyQCU Verification",
        intro: "We received a sign-in request for your BizzyQCU account. Enter the 6-digit verification code below to continue:",
        actionNote: "If you did not try to log in, you can safely ignore this email.",
    },
    registration: {
        label: "Registration email verification",
        badge: "ACCOUNT REGISTRATION",
        subject: "BizzyQCU Registration Verification Code",
        heading: "Verify Your Email Address",
        intro: "Welcome to BizzyQCU! Use the 6-digit verification code below to confirm your email and complete your registration:",
        actionNote: "If you did not create a BizzyQCU account, please disregard this message.",
    },
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_EMAIL_DIR = path.resolve(__dirname, "../../../bizzyqcu-client/src/email");
const EMAIL_HTML_PATH = path.join(CLIENT_EMAIL_DIR, "otp-email.html");
const EMAIL_CSS_PATH = path.join(CLIENT_EMAIL_DIR, "email.css");
const BEE_LOGO_PATH = path.join(CLIENT_EMAIL_DIR, "bizzyqcu-bee-logo.png");
const BEE_LOGO_CID = "bizzyqcu-bee-logo";

const readAsset = (filePath: string): string => {
    try {
        return fs.readFileSync(filePath, "utf-8");
    } catch {
        return "";
    }
};

const renderOtpEmailHtml = (otp: string, purpose: OtpEmailPurpose, logoSrc: string): string => {
    const copy = OTP_EMAIL_COPY[purpose];
    const template = readAsset(EMAIL_HTML_PATH);
    const styles = readAsset(EMAIL_CSS_PATH);

    if (!template) {
        return `<p>${copy.intro} <strong>${otp}</strong></p>`;
    }

    const replacements: Record<string, string> = {
        "{{SUBJECT}}": copy.subject,
        "<!-- {{STYLES}} -->": styles ? `<style>${styles}</style>` : "",
        "{{LOGO_SRC}}": logoSrc,
        "{{BADGE}}": copy.badge,
        "{{HEADING}}": copy.heading,
        "{{INTRO}}": copy.intro,
        "{{OTP}}": otp,
        "{{ACTION_NOTE}}": copy.actionNote,
        "{{YEAR}}": String(new Date().getFullYear()),
    };

    return Object.entries(replacements).reduce(
        (html, [token, value]) => html.split(token).join(value),
        template
    );
};

/**
 * Sends a 6-digit OTP email for login or registration.
 * In development mode, if SMTP credentials are not configured,
 * logs the OTP code directly to console for rapid local testing.
 */
export const sendOtpEmail = async (
    recipient: string,
    otp: string,
    purpose: OtpEmailPurpose = "login"
): Promise<void> => {
    const copy = OTP_EMAIL_COPY[purpose];
    const {
        SMTP_HOST,
        SMTP_PORT,
        SMTP_USER,
        SMTP_PASS,
        SMTP_FROM,
    } = env;

    // Check whether SMTP credentials are configured
    if (
        !SMTP_HOST?.trim() ||
        !SMTP_PORT ||
        !SMTP_USER?.trim() ||
        !SMTP_PASS?.trim()
    ) {
        if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
            console.log("\n========================================================");
            console.log("📧 [DEV EMAIL MOCK] SMTP credentials not configured.");
            console.log(`📧 Purpose: ${copy.label}`);
            console.log(`📧 Recipient: ${recipient}`);
            console.log(`🔑 Verification OTP: ${otp}`);
            console.log("⏱️  Valid for 5 minutes.");
            console.log("========================================================\n");
            return;
        }

        throw new AppError(
            "Email service is not configured.",
            503
        );
    }

    const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: {
            user: SMTP_USER,
            pass: SMTP_PASS,
        },
    });

    const hasLocalLogo = fs.existsSync(BEE_LOGO_PATH);
    const logoSrc = hasLocalLogo
        ? `cid:${BEE_LOGO_CID}`
        : "https://your-cdn-domain.com/assets/bizzyqcu-bee-logo.png";

    try {
        const info = await transporter.sendMail({
            from: SMTP_FROM?.trim() || SMTP_USER,
            to: recipient,
            subject: copy.subject,
            text: `Your BizzyQCU verification code is ${otp}. It expires in 5 minutes. Do not share this code with anyone.`,
            html: renderOtpEmailHtml(otp, purpose, logoSrc),
            attachments: hasLocalLogo
                ? [
                      {
                          filename: "bizzyqcu-bee-logo.png",
                          path: BEE_LOGO_PATH,
                          cid: BEE_LOGO_CID,
                      },
                  ]
                : undefined,
        });

        console.log(`\n📧 [SMTP] Email sent successfully to ${recipient}`);
        console.log(`📧 Subject: ${copy.subject}`);
        console.log(`📧 Message ID: ${info.messageId}`);
        if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
            console.log(`🔑 [DEV OTP CODE]: ${otp}`);
        }
        console.log("");
    } catch (error) {
        console.error(`\n❌ [SMTP ERROR] Failed to send email to ${recipient}:`, error);
        throw error;
    }
};

export type ReceiptEmailType = "order_placed" | "payment_receipt";

export interface OrderReceiptEmailData {
    recipientEmail: string;
    buyerName: string;
    buyerQcuId?: string | null;
    orderNumber: string;
    storeName: string;
    pickupLocation?: string | null;
    deliveryMethod: "ROOM_TO_ROOM" | "PICKUP";
    campusBuilding?: string | null;
    campusRoomNumber?: string | null;
    pickupInstructions?: string | null;
    paymentMethod: "CASH" | "GCASH_PAYMONGO";
    paymentStatus: string;
    paymentReference?: string | null;
    paymongoCheckoutId?: string | null;
    paymongoPaymentIntentId?: string | null;
    totalAmount: number;
    paidAt?: Date | string | null;
    createdAt: Date | string;
    items: Array<{
        productNameSnapshot: string;
        quantity: number;
        unitPriceSnapshot: number | string;
        subtotal: number | string;
    }>;
    receiptType: ReceiptEmailType;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatPhp(value: number | string): string {
    const num = Number(value) || 0;
    return `PHP ${num.toFixed(2)}`;
}

/**
 * Sends a structured HTML + plain-text Order Confirmation or Official Payment Receipt email.
 * Never throws by default if SMTP fails transiently when wrapped at call sites,
 * and prints a clean receipt preview in development when SMTP credentials are absent.
 */
export const sendOrderReceiptEmail = async (
    data: OrderReceiptEmailData
): Promise<void> => {
    const isPaidReceipt = data.receiptType === "payment_receipt";
    const subject = isPaidReceipt
        ? `BizzyQCU Official E-Receipt · Order #${data.orderNumber}`
        : `BizzyQCU Order Confirmation · Order #${data.orderNumber}`;
    const heading = isPaidReceipt ? "Official Payment Receipt" : "Order Confirmation";
    const subheading = isPaidReceipt
        ? "Thank you for your payment! Here is your official digital receipt."
        : "Your order has been placed and is awaiting seller confirmation.";

    const fulfillmentText =
        data.deliveryMethod === "ROOM_TO_ROOM"
            ? `Room-to-Room Delivery (${[data.campusBuilding, data.campusRoomNumber].filter(Boolean).join(", ") || "QCU Campus"})`
            : `Campus Pickup (${data.pickupLocation || "Seller Pickup Counter"}${data.pickupInstructions ? ` · ${data.pickupInstructions}` : ""})`;

    const paymentMethodLabel =
        data.paymentMethod === "GCASH_PAYMONGO"
            ? "GCash / Online (PayMongo)"
            : "Cash on Handover";

    const timestamp = new Date(data.paidAt || data.createdAt).toLocaleString("en-PH", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Manila",
    });

    const itemsRowsHtml = data.items
        .map(
            (item) => `
          <tr>
            <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;">
              ${escapeHtml(item.productNameSnapshot)}
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:13px;text-align:center;">
              ${item.quantity}
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:13px;text-align:right;">
              ${formatPhp(item.unitPriceSnapshot)}
            </td>
            <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-weight:600;font-size:13px;text-align:right;">
              ${formatPhp(item.subtotal)}
            </td>
          </tr>`
        )
        .join("");

    const itemsPlainText = data.items
        .map(
            (item) =>
                `- ${item.productNameSnapshot} x${item.quantity} @ ${formatPhp(item.unitPriceSnapshot)} = ${formatPhp(item.subtotal)}`
        )
        .join("\n");

    const plainText = [
        `BizzyQCU — ${heading}`,
        subheading,
        "",
        `Order Number: #${data.orderNumber}`,
        `Store: ${data.storeName}`,
        `Buyer: ${data.buyerName}${data.buyerQcuId ? ` (QCU ID: ${data.buyerQcuId})` : ""}`,
        `Date: ${timestamp}`,
        `Fulfillment: ${fulfillmentText}`,
        `Payment Method: ${paymentMethodLabel}`,
        `Payment Status: ${data.paymentStatus}`,
        data.paymentReference ? `Payment Ref: ${data.paymentReference}` : null,
        data.paymongoCheckoutId ? `PayMongo Checkout ID: ${data.paymongoCheckoutId}` : null,
        data.paymongoPaymentIntentId ? `PayMongo Intent ID: ${data.paymongoPaymentIntentId}` : null,
        "",
        "Items:",
        itemsPlainText,
        "",
        `Campus Delivery Fee: FREE`,
        `TOTAL: ${formatPhp(data.totalAmount)}`,
        "",
        "Keep this receipt until campus handover is complete.",
    ]
        .filter((line) => line !== null)
        .join("\n");

    const html = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
    <div style="background:#0369a1;padding:24px 28px;color:#ffffff;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#bae6fd;">BizzyQCU Campus Marketplace</div>
      <h1 style="margin:6px 0 4px;font-size:22px;font-weight:800;color:#ffffff;">${escapeHtml(heading)}</h1>
      <p style="margin:0;font-size:13px;color:#e0f2fe;">${escapeHtml(subheading)}</p>
    </div>

    <div style="padding:24px 28px;">
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:20px;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <tr>
            <td style="padding:4px 0;color:#64748b;">Order Number</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;">#${escapeHtml(data.orderNumber)}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Store</td>
            <td style="padding:4px 0;text-align:right;font-weight:600;color:#0f172a;">${escapeHtml(data.storeName)}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Recipient</td>
            <td style="padding:4px 0;text-align:right;font-weight:600;color:#0f172a;">${escapeHtml(data.buyerName)}${data.buyerQcuId ? ` (${escapeHtml(data.buyerQcuId)})` : ""}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Date &amp; Time</td>
            <td style="padding:4px 0;text-align:right;color:#0f172a;">${escapeHtml(timestamp)}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Fulfillment</td>
            <td style="padding:4px 0;text-align:right;color:#0f172a;">${escapeHtml(fulfillmentText)}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Payment Method</td>
            <td style="padding:4px 0;text-align:right;font-weight:600;color:#0f172a;">${escapeHtml(paymentMethodLabel)}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Payment Status</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:${data.paymentStatus === "PAID" ? "#047857" : "#b45309"};">${escapeHtml(data.paymentStatus)}</td>
          </tr>
          ${
              data.paymongoCheckoutId
                  ? `<tr><td style="padding:4px 0;color:#64748b;">PayMongo Session</td><td style="padding:4px 0;text-align:right;font-family:monospace;font-size:12px;color:#0369a1;">${escapeHtml(data.paymongoCheckoutId)}</td></tr>`
                  : ""
          }
          ${
              data.paymentReference
                  ? `<tr><td style="padding:4px 0;color:#64748b;">Reference ID</td><td style="padding:4px 0;text-align:right;font-family:monospace;font-size:12px;color:#475569;">${escapeHtml(data.paymentReference)}</td></tr>`
                  : ""
          }
        </table>
      </div>

      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
        <thead>
          <tr>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:left;font-size:11px;text-transform:uppercase;color:#64748b;">Item</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:center;font-size:11px;text-transform:uppercase;color:#64748b;">Qty</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;">Unit Price</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;">Subtotal</th>
          </tr>
        </thead>
        <tbody>
          ${itemsRowsHtml}
        </tbody>
      </table>

      <div style="border-top:2px solid #e2e8f0;padding-top:12px;">
        <table style="width:100%;border-collapse:collapse;">
          <tr>
            <td style="padding:4px 0;font-size:13px;color:#64748b;">Campus Delivery Fee</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;font-weight:600;color:#047857;">FREE</td>
          </tr>
          <tr>
            <td style="padding:6px 0;font-size:16px;font-weight:800;color:#0f172a;">Total Amount</td>
            <td style="padding:6px 0;text-align:right;font-size:18px;font-weight:800;color:#0369a1;">${formatPhp(data.totalAmount)}</td>
          </tr>
        </table>
      </div>

      <p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#64748b;">
        Present your QCU ID and order number during campus handover. You can also view or print your receipt anytime from <strong>My Orders</strong>.
      </p>
    </div>
  </div>
</body>
</html>`;

    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = env;

    if (!SMTP_HOST?.trim() || !SMTP_PORT || !SMTP_USER?.trim() || !SMTP_PASS?.trim()) {
        if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
            console.log("\n========================================================");
            console.log(`🧾 [DEV RECEIPT MOCK] ${subject}`);
            console.log(`📧 Recipient: ${data.recipientEmail}`);
            console.log(plainText);
            console.log("========================================================\n");
            return;
        }
        return;
    }

    const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: {
            user: SMTP_USER,
            pass: SMTP_PASS,
        },
    });

    try {
        const info = await transporter.sendMail({
            from: SMTP_FROM?.trim() || SMTP_USER,
            to: data.recipientEmail,
            subject,
            text: plainText,
            html,
        });

        console.log(`\n🧾 [SMTP] Receipt email sent to ${data.recipientEmail} (Order #${data.orderNumber}, Message ID: ${info.messageId})`);
    } catch (error) {
        console.error(`\n❌ [SMTP ERROR] Failed to send receipt email for Order #${data.orderNumber} to ${data.recipientEmail}:`, error);
    }
};
