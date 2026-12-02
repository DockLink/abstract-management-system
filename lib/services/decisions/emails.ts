import { prisma } from "@/lib/db/prisma";

/**
 * DEC-05: decision email templates per outcome, editable per event, with
 * merge fields. Missing rows in email_templates fall back to these defaults.
 * Delivery goes through lib/email/dispatch (GEN-03).
 */

export type DecisionTemplateKey =
  | "decision.accept_oral"
  | "decision.accept_poster"
  | "decision.reject"
  | "decision.revisions_requested"
  | "decision.waitlist"
  | "decision.waitlist_offer"
  | "review.revision_resubmitted";

export interface DefaultTemplate {
  key: DecisionTemplateKey;
  label: string;
  /** Who receives it, shown in the template editor. */
  audience: "author" | "reviewer";
  subject: string;
  body: string;
}

export interface MergeField {
  key: string;
  description: string;
}

/** Merge fields available in author-facing decision templates (DEC-05). */
export const DECISION_MERGE_FIELDS: MergeField[] = [
  { key: "author_name", description: "Presenting author, e.g. A.B. Perera" },
  { key: "abstract_title", description: "Abstract title" },
  { key: "ref_no", description: "Reference number, e.g. SLOA26-0042" },
  { key: "presentation_type", description: "oral / poster" },
  { key: "decision", description: "Decision label, e.g. Accept oral" },
  { key: "decision_note", description: "Note entered with the decision" },
  { key: "event_name", description: "Event name" },
  { key: "dashboard_url", description: "Author's My submissions page" },
  { key: "registration_url", description: "Registration page for the event" },
  { key: "registration_deadline", description: "Date the presenter must register by" },
  { key: "deadline", description: "Revision deadline (revisions requested only)" },
  { key: "reviewer_comments", description: "Anonymised reviewer comments, if released" },
];

/** Merge fields for the reviewer notice sent when a revised abstract comes back (DEC-07). */
export const REVIEWER_MERGE_FIELDS: MergeField[] = [
  { key: "reviewer_name", description: "Reviewer's name" },
  { key: "abstract_title", description: "Abstract title" },
  { key: "ref_no", description: "Reference number" },
  { key: "event_name", description: "Event name" },
  { key: "review_url", description: "Link to the review screen" },
  { key: "deadline", description: "Review deadline" },
];

export const DEFAULT_DECISION_TEMPLATES: DefaultTemplate[] = [
  {
    key: "decision.accept_oral",
    label: "Accept Oral",
    audience: "author",
    subject: "Abstract Accepted for Oral Presentation — {ref_no}",
    body: `Dear {author_name},

We are pleased to inform you that your abstract entitled:

"{abstract_title}" (Reference: {ref_no})

has been ACCEPTED for an ORAL presentation at {event_name}.

Next steps:
1. Confirm your presentation slot from your author dashboard:
   {dashboard_url}
2. The presenting author must register and pay by {registration_deadline}:
   {registration_url}
   Your abstract is confirmed for the programme and abstract book once registration is paid.

{decision_note}

{reviewer_comments}

Congratulations, and we look forward to your presentation.

Warm regards,
The Scientific Committee
{event_name}`,
  },
  {
    key: "decision.accept_poster",
    label: "Accept Poster",
    audience: "author",
    subject: "Abstract Accepted for Poster Presentation — {ref_no}",
    body: `Dear {author_name},

We are pleased to inform you that your abstract entitled:

"{abstract_title}" (Reference: {ref_no})

has been ACCEPTED for a POSTER presentation at {event_name}.

Next steps:
1. Confirm your poster slot from your author dashboard:
   {dashboard_url}
2. The presenting author must register and pay by {registration_deadline}:
   {registration_url}
   Your abstract is confirmed for the programme and abstract book once registration is paid.

{decision_note}

{reviewer_comments}

Congratulations, and we look forward to welcoming you.

Warm regards,
The Scientific Committee
{event_name}`,
  },
  {
    key: "decision.reject",
    label: "Reject",
    audience: "author",
    subject: "Abstract Decision — {ref_no}",
    body: `Dear {author_name},

Thank you for submitting your abstract entitled:

"{abstract_title}" (Reference: {ref_no})

to {event_name}.

The Scientific Committee received a large number of high-quality submissions this year. Following peer review, we regret to inform you that your abstract was not selected for presentation.

{decision_note}

{reviewer_comments}

We thank you for your submission and encourage you to submit your future work to upcoming sessions.

Warm regards,
The Scientific Committee
{event_name}`,
  },
  {
    key: "decision.revisions_requested",
    label: "Revisions Requested",
    audience: "author",
    subject: "Revisions Requested for Abstract — {ref_no}",
    body: `Dear {author_name},

Thank you for submitting your abstract entitled:

"{abstract_title}" (Reference: {ref_no})

to {event_name}.

The Scientific Committee has reviewed your submission and requests revisions before a final decision can be made. The revised abstract will go back to the same reviewers.

Revision deadline: {deadline}

Please update and resubmit your abstract from your author dashboard:
{dashboard_url}

{decision_note}

{reviewer_comments}

Warm regards,
The Scientific Committee
{event_name}`,
  },
  {
    key: "decision.waitlist",
    label: "Waitlist",
    audience: "author",
    subject: "Abstract Status: Waitlisted — {ref_no}",
    body: `Dear {author_name},

Thank you for submitting your abstract entitled:

"{abstract_title}" (Reference: {ref_no})

to {event_name}.

Following peer review, your abstract has been placed on the WAITLIST. Should a presentation slot become available, we will notify you immediately.

{decision_note}

{reviewer_comments}

Warm regards,
The Scientific Committee
{event_name}`,
  },
  {
    key: "decision.waitlist_offer",
    label: "Waitlist Offer",
    audience: "author",
    subject: "Presentation Slot Available — {ref_no}",
    body: `Dear {author_name},

A presentation slot has become available at {event_name} for your abstract:

"{abstract_title}" (Reference: {ref_no})

Your abstract has now been ACCEPTED for {presentation_type} presentation.

1. Confirm your slot from your author dashboard:
   {dashboard_url}
2. The presenting author must register and pay by {registration_deadline}:
   {registration_url}

Warm regards,
The Scientific Committee
{event_name}`,
  },
  {
    key: "review.revision_resubmitted",
    label: "Revised Abstract (to reviewers)",
    audience: "reviewer",
    subject: "Revised abstract ready for re-review — {ref_no}",
    body: `Dear {reviewer_name},

The authors of an abstract you reviewed for {event_name} have submitted a revised version:

"{abstract_title}" (Reference: {ref_no})

Your previous scores and comments are kept. Please re-read the abstract, update your review and submit it again:
{review_url}

Review deadline: {deadline}

Thank you,
The Scientific Committee
{event_name}`,
  },
];

export function getTemplateMeta(key: string): DefaultTemplate | undefined {
  return DEFAULT_DECISION_TEMPLATES.find((t) => t.key === key);
}

export function isKnownTemplateKey(key: string): key is DecisionTemplateKey {
  return DEFAULT_DECISION_TEMPLATES.some((t) => t.key === key);
}

export async function getEffectiveTemplate(
  eventId: string,
  key: DecisionTemplateKey,
): Promise<{ subject: string; body: string }> {
  const custom = await prisma.emailTemplate.findUnique({
    where: { eventId_key: { eventId, key } },
  });
  if (custom) return { subject: custom.subject, body: custom.body };

  const def = getTemplateMeta(key);
  if (def) return { subject: def.subject, body: def.body };

  return {
    subject: `Decision on abstract {ref_no}`,
    body: `Dear {author_name},\n\nA decision has been made on your abstract "{abstract_title}". Please visit your portal: {dashboard_url}`,
  };
}

/** Loads several templates for one event in a single query. */
export async function getEffectiveTemplates(
  eventId: string,
  keys: DecisionTemplateKey[],
): Promise<Map<DecisionTemplateKey, { subject: string; body: string }>> {
  const unique = Array.from(new Set(keys));
  const custom = await prisma.emailTemplate.findMany({
    where: { eventId, key: { in: unique } },
  });
  const customMap = new Map(custom.map((c) => [c.key, c]));
  const result = new Map<DecisionTemplateKey, { subject: string; body: string }>();
  for (const key of unique) {
    const c = customMap.get(key);
    const def = getTemplateMeta(key);
    result.set(key, c ? { subject: c.subject, body: c.body } : { subject: def!.subject, body: def!.body });
  }
  return result;
}

/**
 * Replaces {merge_field} placeholders. Unknown placeholders are left as they
 * are so a typo is visible in the preview. Empty optional fields (e.g. no
 * reviewer comments) don't leave runs of blank lines behind. Subjects are
 * kept to one line.
 */
export function renderEmail(
  template: { subject: string; body: string },
  vars: Record<string, string | null | undefined>,
): { subject: string; body: string } {
  const replace = (text: string) =>
    text.replace(/\{([a-z_]+)\}/g, (match, key: string) =>
      Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? "") : match,
    );

  const subject = replace(template.subject).replace(/[\r\n]+/g, " ").trim();
  const body = replace(template.body)
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { subject, body };
}
