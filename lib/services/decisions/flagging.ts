import { prisma } from "@/lib/db/prisma";
import { SubmissionStatus } from "@/app/generated/prisma/client";
import { registrationDueAt } from "./settings";
import { writeAuditLog } from "@/lib/services/events/audit";

/**
 * DEC-09: flag accepted abstracts whose presenting author has not registered
 * by the due date. Runs daily via pg_cron (public.ams_flag_unregistered_submissions,
 * see prisma/migrations/20261201090000_module4_completion) and on demand
 * from the decision board.
 */
export async function flagUnregisteredSubmissions(
  orgId: string,
  eventId: string,
  now: Date = new Date(),
): Promise<{ flaggedCount: number; alreadyFlaggedCount: number; dueAt: string | null }> {
  const event = await prisma.event.findFirst({
    where: { id: eventId, orgId },
    select: { settings: true, registrationCloseAt: true },
  });
  if (!event) throw new Error("Event not found");

  const dueDate = registrationDueAt(event);
  if (!dueDate || now <= dueDate) {
    return { flaggedCount: 0, alreadyFlaggedCount: 0, dueAt: dueDate?.toISOString() ?? null };
  }

  const [flagged, alreadyFlaggedCount] = await Promise.all([
    prisma.submission.updateMany({
      where: {
        orgId,
        eventId,
        deletedAt: null,
        status: SubmissionStatus.ACCEPTED,
        registrationFlaggedAt: null,
      },
      data: { registrationFlaggedAt: now },
    }),
    prisma.submission.count({
      where: {
        orgId,
        eventId,
        deletedAt: null,
        status: SubmissionStatus.ACCEPTED,
        registrationFlaggedAt: { not: null },
      },
    }),
  ]);

  return { flaggedCount: flagged.count, alreadyFlaggedCount, dueAt: dueDate.toISOString() };
}

export type ConfirmationSource = "payment" | "manual";

/**
 * DEC-09 / TKT-11: an accepted abstract becomes Confirmed once its presenting
 * author's registration is paid. Scoped to the event so an id from another
 * event or organisation is never touched. Idempotent: an already confirmed
 * abstract returns success without changes.
 */
export async function confirmSubmissionRegistration(params: {
  orgId: string;
  eventId: string;
  submissionId: string;
}): Promise<{ success: boolean; alreadyConfirmed: boolean }> {
  const submission = await prisma.submission.findFirst({
    where: { id: params.submissionId, orgId: params.orgId, eventId: params.eventId, deletedAt: null },
    select: { id: true, status: true },
  });
  if (!submission) return { success: false, alreadyConfirmed: false };
  if (submission.status === SubmissionStatus.CONFIRMED) return { success: true, alreadyConfirmed: true };
  if (submission.status !== SubmissionStatus.ACCEPTED) return { success: false, alreadyConfirmed: false };

  // Conditional update so two concurrent confirmations cannot both apply.
  const updated = await prisma.submission.updateMany({
    where: { id: submission.id, status: SubmissionStatus.ACCEPTED },
    data: {
      status: SubmissionStatus.CONFIRMED,
      confirmedAt: new Date(),
      registrationFlaggedAt: null,
    },
  });
  return { success: updated.count === 1, alreadyConfirmed: updated.count === 0 };
}

/**
 * Hook for Module 5 (Ticketing): call once a registration is marked paid
 * (PayHere notify with verified signature, approved bank slip, or paid at
 * venue). Confirms every accepted abstract in the event whose presenting
 * author's email matches the paying delegate, and writes the audit log.
 */
export async function onPresenterRegistrationPaid(params: {
  orgId: string;
  eventId: string;
  delegateEmail: string;
  actorId: string;
  registrationId?: string;
}): Promise<{ confirmedSubmissionIds: string[] }> {
  const email = params.delegateEmail.trim();
  if (!email) return { confirmedSubmissionIds: [] };

  const candidates = await prisma.submission.findMany({
    where: {
      orgId: params.orgId,
      eventId: params.eventId,
      deletedAt: null,
      status: SubmissionStatus.ACCEPTED,
      authors: { some: { isPresenting: true, email: { equals: email, mode: "insensitive" } } },
    },
    select: { id: true },
  });

  const confirmed: string[] = [];
  for (const c of candidates) {
    const res = await confirmSubmissionRegistration({
      orgId: params.orgId,
      eventId: params.eventId,
      submissionId: c.id,
    });
    if (res.success && !res.alreadyConfirmed) confirmed.push(c.id);
  }

  if (confirmed.length > 0) {
    await writeAuditLog({
      orgId: params.orgId,
      eventId: params.eventId,
      actorId: params.actorId,
      action: "submissions.confirm_on_payment",
      entity: "Submission",
      after: {
        submissionIds: confirmed,
        registrationId: params.registrationId ?? null,
        source: "payment" satisfies ConfirmationSource,
      },
    });
  }

  return { confirmedSubmissionIds: confirmed };
}
