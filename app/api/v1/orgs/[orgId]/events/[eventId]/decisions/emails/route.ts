import { routeParams } from "@/lib/api/params";
import { ok, serverError } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/supabase";
import { requireEventAdmin } from "@/lib/auth/rbac";
import { emailStatusSummary, retryUndeliveredEmails } from "@/lib/email/dispatch";
import { isEmailConfigured } from "@/lib/email/transport";
import { writeAuditLog } from "@/lib/services/events/audit";

type Ctx = { params: Promise<{ orgId: string; eventId: string }> };

/** Decision + reviewer notification emails for this event. */
const TEMPLATE_PREFIXES = ["decision.", "review."] as const;

/** GEN-03 / DEC-05: delivery status of decision emails for this event. */
export async function GET(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId } = await routeParams(context);
    const admin = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!admin.ok) return admin.response;

    const summaries = await Promise.all(
      TEMPLATE_PREFIXES.map((templatePrefix) => emailStatusSummary({ orgId, eventId, templatePrefix })),
    );
    const total = summaries.reduce(
      (acc, s) => ({
        queued: acc.queued + s.queued,
        sent: acc.sent + s.sent,
        failed: acc.failed + s.failed,
        notConfigured: acc.notConfigured + s.notConfigured,
        lastFailure:
          [acc.lastFailure, s.lastFailure]
            .filter((f): f is NonNullable<typeof f> => !!f)
            .sort((a, b) => b.at.localeCompare(a.at))[0] ?? null,
      }),
      { queued: 0, sent: 0, failed: 0, notConfigured: 0, lastFailure: null as (typeof summaries)[number]["lastFailure"] },
    );

    return ok({ ...total, configured: isEmailConfigured() });
  } catch (error) {
    console.error("GET /decisions/emails error", error);
    return serverError();
  }
}

/** Retry decision emails that failed or were never sent. */
export async function POST(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId } = await routeParams(context);
    const admin = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!admin.ok) return admin.response;

    const reports = await Promise.all(
      TEMPLATE_PREFIXES.map((templatePrefix) => retryUndeliveredEmails({ orgId, eventId, templatePrefix })),
    );
    const report = reports.reduce(
      (acc, r) => ({
        attempted: acc.attempted + r.attempted,
        sent: acc.sent + r.sent,
        failed: acc.failed + r.failed,
        notConfigured: acc.notConfigured + r.notConfigured,
      }),
      { attempted: 0, sent: 0, failed: 0, notConfigured: 0 },
    );

    if (report.attempted > 0) {
      await writeAuditLog({
        orgId,
        eventId,
        actorId: auth.ctx.user.id,
        action: "emails.retry",
        entity: "Event",
        entityId: eventId,
        after: report,
      });
    }

    return ok(report);
  } catch (error) {
    console.error("POST /decisions/emails error", error);
    return serverError();
  }
}
