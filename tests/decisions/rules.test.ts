import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import {
  canTransition,
  isPendingRelease,
  statusForDecision,
  presentationTypeForDecision,
} from "@/lib/services/decisions/state-machine";
import { resolveRevisionDeadline, templateKeyForDecision } from "@/lib/services/decisions/release";
import { classifyByCutoff } from "@/lib/services/decisions/cutoffs";
import { isUnregistered } from "@/lib/services/decisions/board";
import { DecisionRuleError } from "@/lib/services/decisions/errors";
import { canSubmitterEdit } from "@/lib/services/submissions/edit-window";
import { revisionReviewDueAt, REVISION_REVIEW_DAYS } from "@/lib/services/decisions/revisions";

describe("submission state machine (Module 4 status flow)", () => {
  it("maps each decision to its released status", () => {
    expect(statusForDecision("ACCEPT_ORAL")).toBe("ACCEPTED");
    expect(statusForDecision("ACCEPT_POSTER")).toBe("ACCEPTED");
    expect(statusForDecision("REJECT")).toBe("REJECTED");
    expect(statusForDecision("REVISIONS_REQUESTED")).toBe("REVISIONS_REQUESTED");
    expect(statusForDecision("WAITLIST")).toBe("WAITLISTED");
    expect(presentationTypeForDecision("ACCEPT_ORAL")).toBe("ORAL");
    expect(presentationTypeForDecision("REJECT")).toBeNull();
  });

  it("allows the documented transitions only", () => {
    expect(canTransition("UNDER_REVIEW", "ACCEPTED")).toBe(true);
    expect(canTransition("WAITLISTED", "ACCEPTED")).toBe(true);
    expect(canTransition("REVISIONS_REQUESTED", "SUBMITTED")).toBe(true);
    expect(canTransition("ACCEPTED", "CONFIRMED")).toBe(true);
    expect(canTransition("DRAFT", "ACCEPTED")).toBe(false);
    expect(canTransition("REJECTED", "ACCEPTED")).toBe(false);
    expect(canTransition("CONFIRMED", "WITHDRAWN")).toBe(false);
  });

  it("treats only a status-changing, allowed decision as pending release (DEC-04)", () => {
    expect(isPendingRelease({ status: "UNDER_REVIEW", decision: "ACCEPT_ORAL" })).toBe(true);
    expect(isPendingRelease({ status: "UNDER_REVIEW", decision: null })).toBe(false);
    expect(isPendingRelease({ status: "ACCEPTED", decision: "ACCEPT_ORAL" })).toBe(false);
    expect(isPendingRelease({ status: "WITHDRAWN", decision: "ACCEPT_POSTER" })).toBe(false);
  });

  it("uses one email template per outcome (DEC-05)", () => {
    expect(templateKeyForDecision("ACCEPT_ORAL")).toBe("decision.accept_oral");
    expect(templateKeyForDecision("WAITLIST")).toBe("decision.waitlist");
  });
});

describe("revision deadline on release (DEC-07)", () => {
  const now = new Date("2026-12-01T00:00:00Z");

  it("is not needed when no revisions are released", () => {
    expect(resolveRevisionDeadline(["ACCEPT_ORAL", "REJECT"], undefined, now)).toBeNull();
  });

  it("is required when revisions are released", () => {
    expect(() => resolveRevisionDeadline(["REVISIONS_REQUESTED"], undefined, now)).toThrow(DecisionRuleError);
  });

  it("must be in the future and a valid date", () => {
    expect(() => resolveRevisionDeadline(["REVISIONS_REQUESTED"], "2026-11-30T00:00:00Z", now)).toThrow(/future/);
    expect(() => resolveRevisionDeadline(["REVISIONS_REQUESTED"], "not a date", now)).toThrow(/valid/);
    expect(resolveRevisionDeadline(["REVISIONS_REQUESTED"], "2026-12-15T18:29:59Z", now)?.toISOString()).toBe(
      "2026-12-15T18:29:59.000Z",
    );
  });
});

describe("re-review due date for a revised abstract (DEC-07)", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  it("keeps the event review deadline while it is ahead", () => {
    const deadline = new Date("2026-12-20T00:00:00Z");
    expect(revisionReviewDueAt(deadline, now)).toEqual(deadline);
  });
  it("gives a fresh window when the review deadline has passed", () => {
    const due = revisionReviewDueAt(new Date("2026-11-01T00:00:00Z"), now);
    expect(due.getTime() - now.getTime()).toBe(REVISION_REVIEW_DAYS * 86_400_000);
    expect(revisionReviewDueAt(null, now).getTime()).toBe(due.getTime());
  });
});

describe("cut-offs as provisional decisions (DEC-03)", () => {
  const settings = {
    oralMinScore: 7,
    posterMinScore: 5,
    belowCutoff: "WAITLIST" as const,
    minCompletedReviews: 2,
    skipDisputed: true,
  };
  const row = (over: Partial<Parameters<typeof classifyByCutoff>[0]> & { score?: number; reviews?: number; disputed?: boolean } = {}) => ({
    status: "UNDER_REVIEW" as const,
    decisionReleasedAt: null,
    decisionSource: null,
    decision: null,
    scoreStats: {
      completedReviews: over.reviews ?? 2,
      assignedReviews: 2,
      weightedAverageScore: over.score ?? 6,
      standardDeviation: 0,
      scoreGap: 0,
      isDisputed: over.disputed ?? false,
      disputeReason: null,
    },
    ...over,
  });

  it("assigns oral, poster and below-cut-off outcomes by score", () => {
    expect(classifyByCutoff(row({ score: 7 }), settings)).toMatchObject({ kind: "decide", decision: "ACCEPT_ORAL" });
    expect(classifyByCutoff(row({ score: 6.9 }), settings)).toMatchObject({ kind: "decide", decision: "ACCEPT_POSTER" });
    expect(classifyByCutoff(row({ score: 4.9 }), settings)).toMatchObject({ kind: "decide", decision: "WAITLIST" });
    expect(classifyByCutoff(row({ score: 4.9 }), { ...settings, belowCutoff: "NONE" })).toEqual({
      kind: "unaffected",
      reason: null,
    });
  });

  it("never overwrites the admin's manual decision", () => {
    expect(
      classifyByCutoff(row({ score: 9, decision: "REJECT", decisionSource: "MANUAL" }), settings),
    ).toEqual({ kind: "unaffected", reason: "Manual decision kept" });
  });

  it("re-applies over an earlier cut-off decision", () => {
    expect(
      classifyByCutoff(row({ score: 9, decision: "ACCEPT_POSTER", decisionSource: "CUTOFF" }), settings),
    ).toMatchObject({ kind: "decide", decision: "ACCEPT_ORAL" });
  });

  it("leaves released and non-decidable abstracts alone", () => {
    expect(classifyByCutoff(row({ decisionReleasedAt: "2026-11-01T00:00:00Z" }), settings).kind).toBe("unaffected");
    expect(classifyByCutoff(row({ status: "ACCEPTED" }), settings).kind).toBe("unaffected");
  });

  it("skips abstracts with too few reviews or a disagreement flag", () => {
    expect(classifyByCutoff(row({ reviews: 1, score: 9 }), settings)).toMatchObject({ kind: "skip", cause: "reviews" });
    expect(classifyByCutoff(row({ disputed: true, score: 9 }), settings)).toMatchObject({ kind: "skip", cause: "disputed" });
    expect(classifyByCutoff(row({ disputed: true, score: 9 }), { ...settings, skipDisputed: false }).kind).toBe("decide");
  });
});

describe("unregistered accepted abstracts (DEC-09)", () => {
  it("counts only accepted abstracts past the due date or flagged", () => {
    expect(isUnregistered("ACCEPTED", null, true)).toBe(true);
    expect(isUnregistered("ACCEPTED", new Date(), false)).toBe(true);
    expect(isUnregistered("ACCEPTED", null, false)).toBe(false);
    expect(isUnregistered("CONFIRMED", new Date(), true)).toBe(false);
    expect(isUnregistered("WITHDRAWN", new Date(), true)).toBe(false);
  });
});

describe("submitter edit window (EVT-03, EVT-10, DEC-07)", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const base = { revisionDueAt: null, callIsOpen: false, hasExtension: false, now };

  it("drafts follow the call window or a personal extension", () => {
    expect(canSubmitterEdit({ ...base, status: "DRAFT", callIsOpen: true })).toBe(true);
    expect(canSubmitterEdit({ ...base, status: "DRAFT" })).toBe(false);
    expect(canSubmitterEdit({ ...base, status: "DRAFT", hasExtension: true })).toBe(true);
  });

  it("revisions follow the revision deadline even after the call closed", () => {
    expect(
      canSubmitterEdit({ ...base, status: "REVISIONS_REQUESTED", revisionDueAt: new Date("2026-12-10T00:00:00Z") }),
    ).toBe(true);
    expect(
      canSubmitterEdit({
        ...base,
        status: "REVISIONS_REQUESTED",
        callIsOpen: true,
        revisionDueAt: new Date("2026-11-30T00:00:00Z"),
      }),
    ).toBe(false);
  });

  it("never lets authors edit submitted or decided abstracts", () => {
    for (const status of ["SUBMITTED", "UNDER_REVIEW", "ACCEPTED", "CONFIRMED", "REJECTED", "WITHDRAWN"] as const) {
      expect(canSubmitterEdit({ ...base, status, callIsOpen: true, hasExtension: true })).toBe(false);
    }
  });
});
