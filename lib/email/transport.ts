import { Resend } from "resend";

/**
 * GEN-03 email transport (Resend). Server only: RESEND_API_KEY must never
 * reach the client.
 *
 * Env:
 *   RESEND_API_KEY      — Resend API key
 *   EMAIL_FROM_ADDRESS  — verified sender address, e.g. no-reply@mail.example.lk
 *   EMAIL_FROM_NAME     — fallback display name when an event has none
 */

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  /** Display name, e.g. the event or college name (GEN-02). */
  fromName?: string | null;
  replyTo?: string | null;
}

export type SendOutcome =
  | { status: "SENT"; providerMessageId: string | null }
  | { status: "FAILED"; error: string }
  | { status: "NOT_CONFIGURED"; error: string };

/** Resend accepts at most 100 messages per batch request. */
export const RESEND_BATCH_LIMIT = 100;

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM_ADDRESS);
}

/** Builds an RFC 5322 "Name <address>" sender, stripping characters that break the header. */
export function formatFrom(name: string | null | undefined, address: string): string {
  const clean = (name ?? "").replace(/["<>\r\n]/g, "").trim();
  return clean ? `"${clean}" <${address}>` : address;
}

let client: Resend | null = null;
function getClient(): Resend {
  if (!client) client = new Resend(process.env.RESEND_API_KEY);
  return client;
}

/**
 * Sends emails in batches of 100. Returns one outcome per input, in order.
 * Never throws: provider and network errors become FAILED outcomes so the
 * caller can record them in email_logs and retry later.
 */
export async function sendEmails(emails: OutgoingEmail[]): Promise<SendOutcome[]> {
  if (emails.length === 0) return [];

  if (!isEmailConfigured()) {
    const error = "Email sending is not configured (set RESEND_API_KEY and EMAIL_FROM_ADDRESS).";
    return emails.map(() => ({ status: "NOT_CONFIGURED" as const, error }));
  }

  const address = process.env.EMAIL_FROM_ADDRESS!;
  const defaultName = process.env.EMAIL_FROM_NAME ?? null;
  const outcomes: SendOutcome[] = [];

  for (let i = 0; i < emails.length; i += RESEND_BATCH_LIMIT) {
    const chunk = emails.slice(i, i + RESEND_BATCH_LIMIT);
    try {
      const { data, error } = await getClient().batch.send(
        chunk.map((e) => ({
          from: formatFrom(e.fromName ?? defaultName, address),
          to: [e.to],
          subject: e.subject,
          text: e.text,
          ...(e.replyTo ? { replyTo: e.replyTo } : {}),
        })),
      );

      if (error || !data) {
        const message = error?.message ?? "Unknown error from email provider";
        outcomes.push(...chunk.map(() => ({ status: "FAILED" as const, error: message })));
        continue;
      }

      chunk.forEach((_, idx) => {
        outcomes.push({ status: "SENT", providerMessageId: data.data[idx]?.id ?? null });
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outcomes.push(...chunk.map(() => ({ status: "FAILED" as const, error: message })));
    }
  }

  return outcomes;
}
