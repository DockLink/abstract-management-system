import { prisma } from "@/lib/db/prisma";
import { queueAndDeliver, type QueuedEmailInput } from "@/lib/email/dispatch";
import { eventLinks } from "@/lib/services/decisions/notify";

export type NotificationResult = {
  submitterEmailSent: boolean;
  coAuthorEmailsSent: number;
};

/**
 * SUB-12 & SUB-17: confirmation email to the submitter and a notice to each
 * co-author that they were listed. Sent through the GEN-03 email log, so
 * failures are recorded and can be retried. Replies go to the event's
 * contact email, which is how co-authors flag errors.
 */
export async function sendSubmissionNotifications(input: {
  submissionId: string;
  baseUrl?: string;
}): Promise<NotificationResult> {
  const submission = await prisma.submission.findUnique({
    where: { id: input.submissionId },
    include: {
      authors: { orderBy: { sortOrder: "asc" } },
      event: {
        select: { id: true, name: true, slug: true, orgId: true, contactEmail: true, organisation: { select: { slug: true } } },
      },
      submitter: { select: { email: true, fullName: true } },
    },
  });

  if (!submission) {
    return { submitterEmailSent: false, coAuthorEmailsSent: 0 };
  }

  const { event, submitter, authors, refNo, title } = submission;
  const baseUrl = (input.baseUrl || process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
  const { dashboardUrl } = eventLinks(baseUrl, event.organisation.slug, event.slug);
  const authorList = authors
    .map((a) => `${a.initials} ${a.surname}${a.isPresenting ? " (presenting)" : ""}`.trim())
    .join(", ");
  const contactLine = event.contactEmail
    ? `reply to this email or write to ${event.contactEmail}`
    : "reply to this email";

  const rows: QueuedEmailInput[] = [];

  if (submitter.email) {
    rows.push({
      orgId: event.orgId,
      eventId: event.id,
      submissionId: submission.id,
      templateKey: "submission.confirmation",
      toEmail: submitter.email,
      subject: `Abstract received — ${refNo ?? ""} ${title}`.trim(),
      body: [
        `Dear ${submitter.fullName || "author"},`,
        "",
        `Thank you. Your abstract has been submitted to ${event.name}.`,
        "",
        `Reference number: ${refNo ?? "—"}`,
        `Title: ${title}`,
        `Authors: ${authorList}`,
        "",
        "Please quote the reference number in all correspondence. You can view, edit or withdraw your abstract until the submission deadline from your dashboard:",
        dashboardUrl,
        "",
        `${event.name}`,
      ].join("\n"),
    });
  }

  // Co-authors: every listed author whose email differs from the submitter's.
  const seen = new Set([submitter.email.toLowerCase()]);
  const coAuthors = authors.filter((a) => {
    const e = a.email?.trim().toLowerCase();
    if (!e || seen.has(e)) return false;
    seen.add(e);
    return true;
  });

  for (const coAuthor of coAuthors) {
    rows.push({
      orgId: event.orgId,
      eventId: event.id,
      submissionId: submission.id,
      templateKey: "submission.coauthor_notice",
      toEmail: coAuthor.email,
      subject: `You are listed as an author — ${refNo ?? ""} ${title}`.trim(),
      body: [
        `Dear ${`${coAuthor.initials} ${coAuthor.surname}`.trim()},`,
        "",
        `${submitter.fullName || submitter.email} has listed you as an author on an abstract submitted to ${event.name}:`,
        "",
        `Reference number: ${refNo ?? "—"}`,
        `Title: ${title}`,
        `Authors: ${authorList}`,
        "",
        `If your name, affiliation or authorship is wrong, please ${contactLine}, quoting the reference number.`,
        "",
        `${event.name}`,
      ].join("\n"),
    });
  }

  const report = await queueAndDeliver(rows);

  return {
    submitterEmailSent: report.sent > 0 && !!submitter.email,
    coAuthorEmailsSent: Math.max(0, report.sent - (submitter.email ? 1 : 0)),
  };
}
