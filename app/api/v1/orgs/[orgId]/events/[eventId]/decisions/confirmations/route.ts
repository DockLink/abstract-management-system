import { routeParams } from "@/lib/api/params";
import { parseBody } from "@/lib/api/validate";
import { badRequest, ok, serverError, unprocessable } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/supabase";
import { requireEventAdmin } from "@/lib/auth/rbac";
import {
  confirmSubmissionRegistration,
  flagUnregisteredSubmissions,
} from "@/lib/services/decisions/flagging";
import { offerWaitlistSlot } from "@/lib/services/decisions/slots";
import { isDecisionRuleError } from "@/lib/services/decisions/errors";
import { resolveAppBaseUrl } from "@/lib/services/decisions/notify";
import { writeAuditLog } from "@/lib/services/events/audit";
import { confirmationsActionSchema } from "@/lib/validators/decisions";

type Ctx = { params: Promise<{ orgId: string; eventId: string }> };

/**
 * Event admin actions after release:
 *   confirm            — manually mark accepted abstracts Confirmed (DEC-09; e.g. paid outside the system)
 *   offer_waitlist     — promote a waitlisted abstract into a freed slot (DEC-08)
 *   flag_unregistered  — flag accepted abstracts not registered by the due date (DEC-09)
 */
export async function POST(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId } = await routeParams(context);
    const admin = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!admin.ok) return admin.response;

    const json = await request.json();
    const parsed = parseBody(confirmationsActionSchema, json);
    if (!parsed.success) return parsed.response;

    const body = parsed.data;

    if (body.action === "confirm") {
      const confirmedIds: string[] = [];
      const skippedIds: string[] = [];
      for (const submissionId of body.submissionIds) {
        const res = await confirmSubmissionRegistration({ orgId, eventId, submissionId });
        if (res.success && !res.alreadyConfirmed) confirmedIds.push(submissionId);
        else if (!res.success) skippedIds.push(submissionId);
      }

      await writeAuditLog({
        orgId,
        eventId,
        actorId: auth.ctx.user.id,
        action: "submissions.manual_confirm",
        entity: "Submission",
        after: { confirmedIds, skippedIds, source: "manual" },
      });

      return ok({ confirmedCount: confirmedIds.length, skippedCount: skippedIds.length });
    }

    if (body.action === "flag_unregistered") {
      const res = await flagUnregisteredSubmissions(orgId, eventId);
      if (res.flaggedCount > 0) {
        await writeAuditLog({
          orgId,
          eventId,
          actorId: auth.ctx.user.id,
          action: "submissions.flag_unregistered",
          entity: "Event",
          entityId: eventId,
          after: res,
        });
      }
      return ok(res);
    }

    // offer_waitlist
    const waitlistedId =
      body.waitlistedSubmissionId ?? new URL(request.url).searchParams.get("waitlistedId");
    if (!waitlistedId) {
      return badRequest("waitlistedSubmissionId is required for offer_waitlist");
    }

    try {
      const res = await offerWaitlistSlot({
        orgId,
        eventId,
        waitlistedSubmissionId: waitlistedId,
        declinedSubmissionId: body.declinedSubmissionId,
        presentationType: body.presentationType,
        sendEmail: body.sendEmail,
        appBaseUrl: resolveAppBaseUrl(request),
      });

      await writeAuditLog({
        orgId,
        eventId,
        actorId: auth.ctx.user.id,
        action: "decisions.offer_waitlist",
        entity: "Submission",
        entityId: waitlistedId,
        after: {
          promotedRefNo: res.promotedRefNo,
          declinedSubmissionId: body.declinedSubmissionId ?? null,
          presentationType: body.presentationType ?? null,
          delivery: res.delivery,
        },
      });

      return ok(res);
    } catch (err) {
      if (isDecisionRuleError(err)) return unprocessable(err.message);
      throw err;
    }
  } catch (error) {
    console.error("POST /decisions/confirmations error", error);
    return serverError();
  }
}
