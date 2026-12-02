import { prisma } from "@/lib/db/prisma";
import {
  DecisionOutcome,
  DecisionSource,
  PresentationTypeCode,
  SubmissionStatus,
} from "@/app/generated/prisma/client";
import { readDecisionSettings } from "./settings";
import { getDecisionBoard, type DecisionBoardRow } from "./board";
import { DecisionRuleError } from "./errors";
import type { DecisionSettings } from "@/lib/validators/decisions";

export type CutoffVerdict =
  | { kind: "decide"; decision: DecisionOutcome; presentationType: PresentationTypeCode | null }
  | { kind: "skip"; cause: "reviews" | "disputed"; reason: string }
  | { kind: "unaffected"; reason: string | null };

type CutoffRow = Pick<
  DecisionBoardRow,
  "status" | "decisionReleasedAt" | "decisionSource" | "decision" | "scoreStats"
>;

/**
 * DEC-03: provisional decision for one abstract from the score cut-offs.
 * Manual decisions (the admin's override) and released decisions are kept.
 */
export function classifyByCutoff(
  row: CutoffRow,
  settings: Pick<
    DecisionSettings,
    "oralMinScore" | "posterMinScore" | "belowCutoff" | "minCompletedReviews" | "skipDisputed"
  >,
): CutoffVerdict {
  const decidable: SubmissionStatus[] = [
    SubmissionStatus.SUBMITTED,
    SubmissionStatus.UNDER_REVIEW,
    SubmissionStatus.WAITLISTED,
  ];
  if (!decidable.includes(row.status) || row.decisionReleasedAt) {
    return { kind: "unaffected", reason: null };
  }
  if (row.decision && row.decisionSource === DecisionSource.MANUAL) {
    return { kind: "unaffected", reason: "Manual decision kept" };
  }
  const { completedReviews, isDisputed, weightedAverageScore: score } = row.scoreStats;
  if (completedReviews < settings.minCompletedReviews) {
    return {
      kind: "skip",
      cause: "reviews",
      reason: `Fewer than ${settings.minCompletedReviews} reviews (${completedReviews})`,
    };
  }
  if (settings.skipDisputed && isDisputed) {
    return { kind: "skip", cause: "disputed", reason: "Reviewers disagree by more than the set gap" };
  }
  if (settings.oralMinScore != null && score >= settings.oralMinScore) {
    return { kind: "decide", decision: DecisionOutcome.ACCEPT_ORAL, presentationType: PresentationTypeCode.ORAL };
  }
  if (settings.posterMinScore != null && score >= settings.posterMinScore) {
    return { kind: "decide", decision: DecisionOutcome.ACCEPT_POSTER, presentationType: PresentationTypeCode.POSTER };
  }
  if (settings.belowCutoff === "WAITLIST") {
    return { kind: "decide", decision: DecisionOutcome.WAITLIST, presentationType: null };
  }
  if (settings.belowCutoff === "REJECT") {
    return { kind: "decide", decision: DecisionOutcome.REJECT, presentationType: null };
  }
  return { kind: "unaffected", reason: null };
}

function changeFor(
  row: DecisionBoardRow,
  provisionalDecision: DecisionOutcome | null,
  presentationType: PresentationTypeCode | null,
  skipReason: string | null,
): CutoffChange {
  return {
    submissionId: row.id,
    refNo: row.refNo,
    title: row.title,
    categoryName: row.categoryName,
    score: row.scoreStats.weightedAverageScore,
    reviewCount: row.scoreStats.completedReviews,
    currentDecision: row.decision,
    provisionalDecision,
    presentationType,
    isDisputed: row.scoreStats.isDisputed,
    skipReason,
  };
}

export interface CutoffChange {
  submissionId: string;
  refNo: string | null;
  title: string;
  categoryName: string | null;
  score: number;
  reviewCount: number;
  currentDecision: DecisionOutcome | null;
  provisionalDecision: DecisionOutcome | null;
  presentationType: PresentationTypeCode | null;
  isDisputed: boolean;
  skipReason: string | null;
}

export interface CutoffsResult {
  oralCutoff: number | null;
  posterCutoff: number | null;
  belowCutoff: "NONE" | "WAITLIST" | "REJECT";
  minReviews: number;
  skipDisputed: boolean;
  summary: {
    totalEvaluated: number;
    oralAssigned: number;
    posterAssigned: number;
    waitlistAssigned: number;
    rejectAssigned: number;
    skippedReviews: number;
    skippedDisputed: number;
    unaffected: number;
  };
  changes: CutoffChange[];
}

export async function previewOrApplyCutoffs(
  orgId: string,
  eventId: string,
  mode: "preview" | "apply",
  categoryId?: string,
  actorId?: string,
): Promise<CutoffsResult> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { settings: true },
  });
  if (!event) throw new Error("Event not found");

  const settings = readDecisionSettings(event);
  const { oralMinScore, posterMinScore, belowCutoff, minCompletedReviews, skipDisputed } = settings;
  if (oralMinScore == null && posterMinScore == null) {
    throw new DecisionRuleError("Set an oral or poster cut-off score first.");
  }
  if (oralMinScore != null && posterMinScore != null && posterMinScore > oralMinScore) {
    throw new DecisionRuleError("The poster cut-off cannot be higher than the oral cut-off.");
  }

  const board = await getDecisionBoard(
    orgId,
    eventId,
    { categoryId },
    categoryId ? [categoryId] : null,
  );

  let oralAssigned = 0;
  let posterAssigned = 0;
  let waitlistAssigned = 0;
  let rejectAssigned = 0;
  let skippedReviews = 0;
  let skippedDisputed = 0;
  let unaffected = 0;

  const changes: CutoffChange[] = [];
  const toUpdate: Array<{
    id: string;
    decision: DecisionOutcome;
    presentationType: PresentationTypeCode | null;
  }> = [];

  for (const row of board.rows) {
    const verdict = classifyByCutoff(row, settings);

    if (verdict.kind === "unaffected") {
      unaffected++;
      if (verdict.reason) {
        changes.push(changeFor(row, null, null, verdict.reason));
      }
      continue;
    }
    if (verdict.kind === "skip") {
      if (verdict.cause === "reviews") skippedReviews++;
      else skippedDisputed++;
      changes.push(changeFor(row, null, null, verdict.reason));
      continue;
    }

    if (verdict.decision === DecisionOutcome.ACCEPT_ORAL) oralAssigned++;
    else if (verdict.decision === DecisionOutcome.ACCEPT_POSTER) posterAssigned++;
    else if (verdict.decision === DecisionOutcome.WAITLIST) waitlistAssigned++;
    else if (verdict.decision === DecisionOutcome.REJECT) rejectAssigned++;

    changes.push(changeFor(row, verdict.decision, verdict.presentationType, null));
    toUpdate.push({
      id: row.id,
      decision: verdict.decision,
      presentationType: verdict.presentationType,
    });
  }

  if (mode === "apply" && toUpdate.length > 0) {
    const now = new Date();
    await prisma.$transaction(
      toUpdate.map((u) =>
        // Re-check at write time: never overwrite a manual or released decision.
        prisma.submission.updateMany({
          where: {
            id: u.id,
            decisionReleasedAt: null,
            OR: [{ decisionSource: null }, { decisionSource: DecisionSource.CUTOFF }],
          },
          data: {
            decision: u.decision,
            presentationType: u.presentationType,
            decisionSource: DecisionSource.CUTOFF,
            decidedAt: now,
            decidedById: actorId ?? null,
          },
        }),
      ),
    );
  }

  return {
    oralCutoff: oralMinScore,
    posterCutoff: posterMinScore,
    belowCutoff,
    minReviews: minCompletedReviews,
    skipDisputed,
    summary: {
      totalEvaluated: board.rows.length,
      oralAssigned,
      posterAssigned,
      waitlistAssigned,
      rejectAssigned,
      skippedReviews,
      skippedDisputed,
      unaffected,
    },
    changes,
  };
}

