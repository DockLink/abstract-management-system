import { prisma } from "@/lib/db/prisma";
import { EmailDeliveryStatus } from "@/app/generated/prisma/client";
import { sendEmails, type OutgoingEmail, type SendOutcome } from "./transport";

/**
 * GEN-03: every system email is first written to email_logs (QUEUED), then
 * delivered, and the row is updated with the outcome. Failed or unconfigured
 * sends stay in the log and can be retried from the decisions screen.
 */

export interface QueuedEmailInput {
  orgId: string;
  eventId: string;
  submissionId?: string | null;
  templateKey: string;
  toEmail: string;
  subject: string;
  body: string;
}

export interface DeliveryReport {
  attempted: number;
  sent: number;
  failed: number;
  notConfigured: number;
}

/** A QUEUED row younger than this may still be mid-send by another request. */
const QUEUED_GRACE_MS = 2 * 60 * 1000;
/** Stop retrying a row automatically after this many attempts. */
export const MAX_EMAIL_ATTEMPTS = 5;

/** Writes email_logs rows (QUEUED) and returns their ids, in input order. */
export async function queueEmails(rows: QueuedEmailInput[]): Promise<string[]> {
  if (rows.length === 0) return [];
  const created = await prisma.emailLog.createManyAndReturn({
    data: rows.map((r) => ({
      orgId: r.orgId,
      eventId: r.eventId,
      submissionId: r.submissionId ?? null,
      templateKey: r.templateKey,
      toEmail: r.toEmail,
      subject: r.subject,
      body: r.body,
      status: EmailDeliveryStatus.QUEUED,
    })),
    select: { id: true },
  });
  return created.map((c) => c.id);
}

/** Event branding for the From header (GEN-02) and Reply-To. */
async function senderFor(eventIds: string[]) {
  const events = await prisma.event.findMany({
    where: { id: { in: eventIds } },
    select: {
      id: true,
      name: true,
      contactEmail: true,
      settings: true,
      organisation: { select: { name: true } },
    },
  });
  return new Map(
    events.map((e) => {
      const settings = (e.settings ?? {}) as Record<string, unknown>;
      const configured =
        typeof settings.emailSenderName === "string" && settings.emailSenderName.trim()
          ? settings.emailSenderName.trim()
          : null;
      return [e.id, { fromName: configured ?? e.name, replyTo: e.contactEmail }];
    }),
  );
}

export function summariseOutcomes(outcomes: SendOutcome[]): DeliveryReport {
  return {
    attempted: outcomes.length,
    sent: outcomes.filter((o) => o.status === "SENT").length,
    failed: outcomes.filter((o) => o.status === "FAILED").length,
    notConfigured: outcomes.filter((o) => o.status === "NOT_CONFIGURED").length,
  };
}

/** Sends the given email_logs rows and records each outcome. Never throws on provider errors. */
export async function deliverEmailLogs(ids: string[]): Promise<DeliveryReport> {
  if (ids.length === 0) return { attempted: 0, sent: 0, failed: 0, notConfigured: 0 };

  const logs = await prisma.emailLog.findMany({
    where: { id: { in: ids }, status: { not: EmailDeliveryStatus.SENT } },
    orderBy: { createdAt: "asc" },
  });
  if (logs.length === 0) return { attempted: 0, sent: 0, failed: 0, notConfigured: 0 };

  const senders = await senderFor(Array.from(new Set(logs.map((l) => l.eventId))));

  const outgoing: OutgoingEmail[] = logs.map((l) => ({
    to: l.toEmail,
    subject: l.subject,
    text: l.body,
    fromName: senders.get(l.eventId)?.fromName ?? null,
    replyTo: senders.get(l.eventId)?.replyTo ?? null,
  }));

  const outcomes = await sendEmails(outgoing);
  const now = new Date();

  await prisma.$transaction(
    logs.map((log, i) => {
      const o = outcomes[i];
      return prisma.emailLog.update({
        where: { id: log.id },
        data: {
          attempts: { increment: 1 },
          lastAttemptAt: now,
          status: EmailDeliveryStatus[o.status],
          error: o.status === "SENT" ? null : o.error,
          providerMessageId: o.status === "SENT" ? o.providerMessageId : log.providerMessageId,
          sentAt: o.status === "SENT" ? now : null,
        },
      });
    }),
  );

  return summariseOutcomes(outcomes);
}

/** Queue and immediately deliver. Returns the delivery report. */
export async function queueAndDeliver(rows: QueuedEmailInput[]): Promise<DeliveryReport & { queued: number }> {
  const ids = await queueEmails(rows);
  const report = await deliverEmailLogs(ids);
  return { ...report, queued: ids.length };
}

/**
 * Retries undelivered emails for one event: FAILED / NOT_CONFIGURED rows and
 * QUEUED rows that were left behind (older than the grace period), up to
 * MAX_EMAIL_ATTEMPTS. Optional templateKey prefix, e.g. "decision.".
 */
export async function retryUndeliveredEmails(params: {
  orgId: string;
  eventId: string;
  templatePrefix?: string;
}): Promise<DeliveryReport> {
  const staleBefore = new Date(Date.now() - QUEUED_GRACE_MS);
  const rows = await prisma.emailLog.findMany({
    where: {
      orgId: params.orgId,
      eventId: params.eventId,
      attempts: { lt: MAX_EMAIL_ATTEMPTS },
      ...(params.templatePrefix ? { templateKey: { startsWith: params.templatePrefix } } : {}),
      OR: [
        { status: { in: [EmailDeliveryStatus.FAILED, EmailDeliveryStatus.NOT_CONFIGURED] } },
        { status: EmailDeliveryStatus.QUEUED, createdAt: { lt: staleBefore } },
      ],
    },
    select: { id: true },
    take: 1000,
  });
  return deliverEmailLogs(rows.map((r) => r.id));
}

export interface EmailStatusSummary {
  queued: number;
  sent: number;
  failed: number;
  notConfigured: number;
  lastFailure: { toEmail: string; error: string | null; at: string } | null;
}

/** Delivery counts for one event, optionally limited to a template key prefix. */
export async function emailStatusSummary(params: {
  orgId: string;
  eventId: string;
  templatePrefix?: string;
}): Promise<EmailStatusSummary> {
  const where = {
    orgId: params.orgId,
    eventId: params.eventId,
    ...(params.templatePrefix ? { templateKey: { startsWith: params.templatePrefix } } : {}),
  };
  const [groups, lastFailure] = await Promise.all([
    prisma.emailLog.groupBy({ by: ["status"], where, _count: { _all: true } }),
    prisma.emailLog.findFirst({
      where: {
        ...where,
        status: { in: [EmailDeliveryStatus.FAILED, EmailDeliveryStatus.NOT_CONFIGURED] },
      },
      orderBy: { createdAt: "desc" },
      select: { toEmail: true, error: true, createdAt: true },
    }),
  ]);
  const count = (s: EmailDeliveryStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
  return {
    queued: count(EmailDeliveryStatus.QUEUED),
    sent: count(EmailDeliveryStatus.SENT),
    failed: count(EmailDeliveryStatus.FAILED),
    notConfigured: count(EmailDeliveryStatus.NOT_CONFIGURED),
    lastFailure: lastFailure
      ? { toEmail: lastFailure.toEmail, error: lastFailure.error, at: lastFailure.createdAt.toISOString() }
      : null,
  };
}
