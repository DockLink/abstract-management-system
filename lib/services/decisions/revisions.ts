import { prisma } from "@/lib/db/prisma";
import { ReviewAssignmentStatus } from "@/app/generated/prisma/client";
import { getEffectiveTemplate, renderEmail } from "./emails";
import { eventLinks } from "./notify";
import { queueAndDeliver } from "@/lib/email/dispatch";
import { formatLongDate } from "@/lib/dates";

/** Re-review window when the event's review deadline has already passed. */
export const REVISION_REVIEW_DAYS = 7;

/**
 * Due date for re-reviewing a revised abstract: the event's review deadline
 * if it is still ahead, otherwise REVISION_REVIEW_DAYS from now.
 */
export function revisionReviewDueAt(reviewDeadlineAt: Date | null, now: Date = new Date()): Date {
  if (reviewDeadlineAt && reviewDeadlineAt > now) return reviewDeadlineAt;
  return new Date(now.getTime() + REVISION_REVIEW_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * DEC-07: when an author resubmits after "Revisions requested", the abstract
 * goes back to the same reviewers (conflicted assignments excluded). Their
 * earlier scores and comments are kept as a draft to update, the assignment
 * is reopened with a new due date, and each reviewer is emailed.
 */
export async function reopenReviewsForRevision(params: {
  orgId: string;
  eventId: string;
  submissionId: string;
  appBaseUrl: string;
}): Promise<{ reopened: number; dueAt: Date }> {
  const { orgId, eventId, submissionId, appBaseUrl } = params;

  const [event, submission, assignments] = await Promise.all([
    prisma.event.findFirst({
      where: { id: eventId, orgId },
      select: { name: true, slug: true, reviewDeadlineAt: true, organisation: { select: { slug: true } } },
    }),
    prisma.submission.findFirst({
      where: { id: submissionId, orgId, eventId },
      select: { title: true, refNo: true },
    }),
    prisma.reviewAssignment.findMany({
      where: { orgId, eventId, submissionId, status: { not: ReviewAssignmentStatus.CONFLICT } },
      include: { reviewer: { select: { email: true, fullName: true } } },
    }),
  ]);

  const dueAt = revisionReviewDueAt(event?.reviewDeadlineAt ?? null);
  if (!event || !submission || assignments.length === 0) return { reopened: 0, dueAt };

  const ids = assignments.map((a) => a.id);
  await prisma.$transaction([
    prisma.reviewAssignment.updateMany({
      where: { id: { in: ids } },
      data: { status: ReviewAssignmentStatus.IN_PROGRESS, dueAt },
    }),
    // Keep the previous review as a draft so the reviewer can update it.
    prisma.review.updateMany({
      where: { assignmentId: { in: ids } },
      data: { isDraft: true },
    }),
  ]);

  const template = await getEffectiveTemplate(eventId, "review.revision_resubmitted");
  const links = eventLinks(appBaseUrl, event.organisation.slug, event.slug);

  await queueAndDeliver(
    assignments
      .filter((a) => a.reviewer.email)
      .map((a) => {
        // Blind review (REV-03): the reviewer email carries no author details.
        const rendered = renderEmail(template, {
          reviewer_name: a.reviewer.fullName || a.reviewer.email,
          abstract_title: submission.title,
          ref_no: submission.refNo ?? "",
          event_name: event.name,
          review_url: `${links.reviewsUrl}/${a.id}`,
          deadline: formatLongDate(dueAt),
        });
        return {
          orgId,
          eventId,
          submissionId,
          templateKey: "review.revision_resubmitted",
          toEmail: a.reviewer.email,
          subject: rendered.subject,
          body: rendered.body,
        };
      }),
  );

  return { reopened: ids.length, dueAt };
}
