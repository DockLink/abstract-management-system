import type { SubmissionStatus } from "@/app/generated/prisma/client";

/**
 * Whether a submitter (not an admin) may edit or (re)submit right now.
 *
 * - DRAFT: while the call is open (EVT-03) or with a personal extension (EVT-10).
 * - REVISIONS_REQUESTED (DEC-07): until the revision deadline set at release,
 *   independent of the main call, or with a personal extension. Older rows
 *   released without a deadline fall back to the call window.
 * - Anything else: never.
 */
export function canSubmitterEdit(input: {
  status: SubmissionStatus;
  revisionDueAt: Date | null;
  callIsOpen: boolean;
  hasExtension: boolean;
  now?: Date;
}): boolean {
  const now = input.now ?? new Date();
  if (input.status === "DRAFT") return input.callIsOpen || input.hasExtension;
  if (input.status === "REVISIONS_REQUESTED") {
    if (input.hasExtension) return true;
    if (input.revisionDueAt) return now <= input.revisionDueAt;
    return input.callIsOpen;
  }
  return false;
}

export function editWindowClosedMessage(status: SubmissionStatus): string {
  return status === "REVISIONS_REQUESTED"
    ? "The revision deadline has passed."
    : "The submission deadline has passed.";
}
