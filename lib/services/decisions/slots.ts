import { prisma } from "@/lib/db/prisma";
import {
  DecisionOutcome,
  PresentationTypeCode,
  SlotResponse,
  SubmissionStatus,
} from "@/app/generated/prisma/client";
import { getEffectiveTemplate, renderEmail } from "./emails";
import { decisionRecipients, eventLinks } from "./notify";
import { registrationDueAt } from "./settings";
import { DecisionRuleError } from "./errors";
import { DECISION_LABEL } from "./state-machine";
import { queueAndDeliver, type DeliveryReport } from "@/lib/email/dispatch";
import { formatLongDate } from "@/lib/dates";

/**
 * DEC-08: the submitter of an accepted (released) abstract confirms or
 * declines the slot. Declining withdraws the abstract so the slot can be
 * offered to the waitlist.
 */
export async function respondToSlot(params: {
  orgId: string;
  eventId: string;
  submissionId: string;
  userId: string;
  response: "CONFIRMED" | "DECLINED";
  reason?: string;
}): Promise<{ success: true; status: SubmissionStatus; slotResponse: SlotResponse }> {
  const { orgId, eventId, submissionId, userId, response, reason } = params;

  const submission = await prisma.submission.findFirst({
    where: { id: submissionId, orgId, eventId, deletedAt: null },
  });
  if (!submission) throw new DecisionRuleError("Submission not found");

  if (submission.submitterId !== userId) {
    throw new DecisionRuleError("Only the submitter can respond to this presentation slot");
  }
  if (submission.status !== SubmissionStatus.ACCEPTED || !submission.decisionReleasedAt) {
    throw new DecisionRuleError("You can only respond to a slot for an accepted abstract");
  }
  if (submission.slotResponse === SlotResponse.DECLINED) {
    throw new DecisionRuleError("This slot has already been declined");
  }

  const now = new Date();

  if (response === "CONFIRMED") {
    const updated = await prisma.submission.update({
      where: { id: submissionId },
      data: { slotResponse: SlotResponse.CONFIRMED, slotRespondedAt: now },
    });
    return { success: true, status: updated.status, slotResponse: SlotResponse.CONFIRMED };
  }

  const updated = await prisma.submission.update({
    where: { id: submissionId },
    data: {
      slotResponse: SlotResponse.DECLINED,
      slotRespondedAt: now,
      status: SubmissionStatus.WITHDRAWN,
      withdrawnAt: now,
      decisionNote: reason?.trim() ? `Declined slot: ${reason.trim()}` : "Author declined presentation slot",
    },
  });
  return { success: true, status: updated.status, slotResponse: SlotResponse.DECLINED };
}

/**
 * DEC-08: promote a waitlisted abstract into a freed slot. With a declined
 * submission, the promoted abstract takes over its presentation type, and
 * each declined slot can be filled only once. Without one (the admin frees
 * a slot for another reason), the presentation type must be given.
 */
export async function offerWaitlistSlot(params: {
  orgId: string;
  eventId: string;
  waitlistedSubmissionId: string;
  declinedSubmissionId?: string;
  presentationType?: PresentationTypeCode;
  sendEmail?: boolean;
  appBaseUrl?: string;
}): Promise<{ success: true; promotedRefNo: string | null; delivery: DeliveryReport | null }> {
  const {
    orgId,
    eventId,
    waitlistedSubmissionId,
    declinedSubmissionId,
    sendEmail = true,
    appBaseUrl = "",
  } = params;

  const [waitlisted, event] = await Promise.all([
    prisma.submission.findFirst({
      where: { id: waitlistedSubmissionId, orgId, eventId, deletedAt: null },
      include: {
        submitter: { select: { email: true, fullName: true } },
        authors: {
          orderBy: { sortOrder: "asc" },
          select: { surname: true, initials: true, email: true, isPresenting: true },
        },
      },
    }),
    prisma.event.findFirst({
      where: { id: eventId, orgId },
      include: { organisation: { select: { slug: true } } },
    }),
  ]);

  if (!event) throw new DecisionRuleError("Event not found");
  if (!waitlisted) throw new DecisionRuleError("Waitlisted submission not found");
  if (waitlisted.status !== SubmissionStatus.WAITLISTED || !waitlisted.decisionReleasedAt) {
    throw new DecisionRuleError("Only a released waitlisted abstract can be offered a slot");
  }

  let presentationType: PresentationTypeCode | null = params.presentationType ?? null;

  if (declinedSubmissionId) {
    const declined = await prisma.submission.findFirst({
      where: { id: declinedSubmissionId, orgId, eventId },
    });
    if (!declined) throw new DecisionRuleError("Declined submission not found");
    if (declined.slotResponse !== SlotResponse.DECLINED) {
      throw new DecisionRuleError("That abstract has not declined its slot");
    }
    const alreadyFilled = await prisma.submission.findFirst({
      where: { slotFilledById: declinedSubmissionId, eventId },
      select: { refNo: true },
    });
    if (alreadyFilled) {
      throw new DecisionRuleError(
        `This slot was already offered to ${alreadyFilled.refNo ?? "another abstract"}`,
      );
    }
    presentationType = params.presentationType ?? declined.presentationType ?? null;
  }

  if (!presentationType) {
    throw new DecisionRuleError("Choose oral or poster for the promoted abstract");
  }

  const decision =
    presentationType === PresentationTypeCode.ORAL
      ? DecisionOutcome.ACCEPT_ORAL
      : DecisionOutcome.ACCEPT_POSTER;
  const now = new Date();

  // Guard against a double click promoting twice: only update while still WAITLISTED.
  const updated = await prisma.submission.updateMany({
    where: { id: waitlisted.id, status: SubmissionStatus.WAITLISTED },
    data: {
      status: SubmissionStatus.ACCEPTED,
      decision,
      presentationType,
      decidedAt: now,
      decisionReleasedAt: now,
      slotResponse: null,
      slotRespondedAt: null,
      slotFilledById: declinedSubmissionId ?? null,
      registrationFlaggedAt: null,
    },
  });
  if (updated.count === 0) {
    throw new DecisionRuleError("This abstract was already promoted");
  }

  let delivery: DeliveryReport | null = null;
  if (sendEmail) {
    const template = await getEffectiveTemplate(eventId, "decision.waitlist_offer");
    const { authorName, emails } = decisionRecipients(waitlisted);
    const links = eventLinks(appBaseUrl, event.organisation.slug, event.slug);
    const regDue = registrationDueAt(event);

    const rendered = renderEmail(template, {
      author_name: authorName,
      abstract_title: waitlisted.title,
      ref_no: waitlisted.refNo ?? "",
      presentation_type: presentationType.toLowerCase(),
      decision: DECISION_LABEL[decision],
      decision_note: "",
      event_name: event.name,
      dashboard_url: links.dashboardUrl,
      registration_url: links.registrationUrl,
      registration_deadline: regDue ? formatLongDate(regDue) : "the registration deadline",
      deadline: "",
      reviewer_comments: "",
    });

    delivery = await queueAndDeliver(
      emails.map((toEmail) => ({
        orgId,
        eventId,
        submissionId: waitlisted.id,
        templateKey: "decision.waitlist_offer",
        toEmail,
        subject: rendered.subject,
        body: rendered.body,
      })),
    );
  }

  return { success: true, promotedRefNo: waitlisted.refNo, delivery };
}
