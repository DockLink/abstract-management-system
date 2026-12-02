import { prisma } from "@/lib/db/prisma";
import {
  DecisionOutcome,
  ReviewAssignmentStatus,
  SubmissionStatus,
} from "@/app/generated/prisma/client";
import { statusForDecision, DECISION_LABEL, canTransition } from "./state-machine";
import { getEffectiveTemplates, renderEmail, type DecisionTemplateKey } from "./emails";
import { decisionRecipients, eventLinks } from "./notify";
import { registrationDueAt } from "./settings";
import { DecisionRuleError } from "./errors";
import { queueAndDeliver, type QueuedEmailInput, type DeliveryReport } from "@/lib/email/dispatch";
import { formatLongDate } from "@/lib/dates";

export interface ReleaseParams {
  orgId: string;
  eventId: string;
  categoryId?: string;
  submissionIds?: string[];
  includeReviewerComments: boolean;
  revisionDueAt?: string;
  sendEmails: boolean;
  actorId: string;
  appBaseUrl?: string;
}

export interface ReleaseResult {
  releasedCount: number;
  emailsQueued: number;
  delivery: DeliveryReport;
  skipped: Array<{ id: string; refNo: string | null; reason: string }>;
  submissions: Array<{
    id: string;
    refNo: string | null;
    title: string;
    decision: DecisionOutcome;
    newStatus: SubmissionStatus;
    recipientEmails: string[];
  }>;
}

export function templateKeyForDecision(decision: DecisionOutcome): DecisionTemplateKey {
  switch (decision) {
    case DecisionOutcome.ACCEPT_ORAL:
      return "decision.accept_oral";
    case DecisionOutcome.ACCEPT_POSTER:
      return "decision.accept_poster";
    case DecisionOutcome.REJECT:
      return "decision.reject";
    case DecisionOutcome.REVISIONS_REQUESTED:
      return "decision.revisions_requested";
    case DecisionOutcome.WAITLIST:
      return "decision.waitlist";
  }
}

/**
 * DEC-07: a "Revisions requested" release must carry a deadline in the
 * future, otherwise the author could edit indefinitely. Returns the parsed
 * date (or null when no revisions are being released).
 */
export function resolveRevisionDeadline(
  decisions: Array<DecisionOutcome | null>,
  revisionDueAt: string | undefined,
  now: Date = new Date(),
): Date | null {
  const hasRevisions = decisions.includes(DecisionOutcome.REVISIONS_REQUESTED);
  if (!hasRevisions) return null;
  if (!revisionDueAt) {
    throw new DecisionRuleError(
      "Set a revision deadline before releasing 'Revisions requested' decisions.",
    );
  }
  const due = new Date(revisionDueAt);
  if (Number.isNaN(due.getTime())) {
    throw new DecisionRuleError("The revision deadline is not a valid date.");
  }
  if (due <= now) {
    throw new DecisionRuleError("The revision deadline must be in the future.");
  }
  return due;
}

/**
 * DEC-04: moves held decisions to the author-visible status, optionally for
 * one category or a list of submissions, and sends the outcome emails
 * (DEC-05) with optional anonymised reviewer comments (DEC-06).
 */
export async function releaseDecisions(params: ReleaseParams): Promise<ReleaseResult> {
  const {
    orgId,
    eventId,
    categoryId,
    submissionIds,
    includeReviewerComments,
    revisionDueAt,
    sendEmails,
    appBaseUrl = "",
  } = params;

  const event = await prisma.event.findFirst({
    where: { id: eventId, orgId, deletedAt: null },
    include: { organisation: { select: { slug: true, name: true } } },
  });
  if (!event) throw new DecisionRuleError("Event not found");

  const where: Record<string, unknown> = {
    orgId,
    eventId,
    deletedAt: null,
    decision: { not: null },
    decisionReleasedAt: null,
  };
  if (submissionIds && submissionIds.length > 0) {
    where.id = { in: submissionIds };
  }
  if (categoryId) {
    where.categoryId = categoryId;
  }

  const submissions = await prisma.submission.findMany({
    where,
    include: {
      submitter: { select: { id: true, email: true, fullName: true } },
      authors: {
        orderBy: { sortOrder: "asc" },
        select: { surname: true, initials: true, email: true, isPresenting: true },
      },
      reviewAssignments: {
        where: { status: ReviewAssignmentStatus.COMPLETED },
        orderBy: { createdAt: "asc" },
        include: { review: { select: { commentAuthor: true, isDraft: true } } },
      },
    },
    orderBy: { refNo: "asc" },
  });

  // Only decisions whose status move is allowed are released; the rest are reported.
  const releasable = submissions.filter((s) => canTransition(s.status, statusForDecision(s.decision!)));
  const skipped = submissions
    .filter((s) => !releasable.includes(s))
    .map((s) => ({
      id: s.id,
      refNo: s.refNo,
      reason: `Cannot move from ${s.status.toLowerCase().replace(/_/g, " ")} to ${statusForDecision(s.decision!).toLowerCase().replace(/_/g, " ")}`,
    }));

  const revisionDue = resolveRevisionDeadline(
    releasable.map((s) => s.decision),
    revisionDueAt,
  );

  const now = new Date();
  const links = eventLinks(appBaseUrl, event.organisation.slug, event.slug);
  const regDue = registrationDueAt(event);
  const templates = sendEmails
    ? await getEffectiveTemplates(eventId, releasable.map((s) => templateKeyForDecision(s.decision!)))
    : new Map();

  const released: ReleaseResult["submissions"] = [];
  const emails: QueuedEmailInput[] = [];

  await prisma.$transaction(
    releasable.map((s) => {
      const decision = s.decision!;
      return prisma.submission.update({
        where: { id: s.id },
        data: {
          status: statusForDecision(decision),
          decisionReleasedAt: now,
          reviewsReleased: includeReviewerComments,
          revisionDueAt: decision === DecisionOutcome.REVISIONS_REQUESTED ? revisionDue : null,
          // A new release starts a fresh registration / slot cycle.
          registrationFlaggedAt: null,
        },
      });
    }),
  );

  for (const s of releasable) {
    const decision = s.decision!;
    const { authorName, emails: to } = decisionRecipients(s);

    released.push({
      id: s.id,
      refNo: s.refNo,
      title: s.title,
      decision,
      newStatus: statusForDecision(decision),
      recipientEmails: to,
    });

    if (!sendEmails || to.length === 0) continue;

    let commentsText = "";
    if (includeReviewerComments) {
      const comments = s.reviewAssignments
        .filter((a) => a.review && !a.review.isDraft)
        .map((a) => a.review!.commentAuthor?.trim())
        .filter((c): c is string => !!c);
      if (comments.length > 0) {
        commentsText =
          "Reviewer feedback:\n\n" + comments.map((c, i) => `Reviewer ${i + 1}:\n${c}`).join("\n\n");
      }
    }

    const templateKey = templateKeyForDecision(decision);
    const rendered = renderEmail(templates.get(templateKey)!, {
      author_name: authorName,
      abstract_title: s.title,
      ref_no: s.refNo ?? "",
      presentation_type: s.presentationType ? s.presentationType.toLowerCase() : "",
      decision: DECISION_LABEL[decision],
      decision_note: s.decisionNote ?? "",
      event_name: event.name,
      dashboard_url: links.dashboardUrl,
      registration_url: links.registrationUrl,
      registration_deadline: regDue ? formatLongDate(regDue) : "the registration deadline",
      deadline: revisionDue ? formatLongDate(revisionDue) : "",
      reviewer_comments: commentsText,
    });

    for (const toEmail of to) {
      emails.push({
        orgId,
        eventId,
        submissionId: s.id,
        templateKey,
        toEmail,
        subject: rendered.subject,
        body: rendered.body,
      });
    }
  }

  const delivery = await queueAndDeliver(emails);

  return {
    releasedCount: released.length,
    emailsQueued: delivery.queued,
    delivery: {
      attempted: delivery.attempted,
      sent: delivery.sent,
      failed: delivery.failed,
      notConfigured: delivery.notConfigured,
    },
    skipped,
    submissions: released,
  };
}
