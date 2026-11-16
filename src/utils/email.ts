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

    await transporter.sendMail({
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
};
