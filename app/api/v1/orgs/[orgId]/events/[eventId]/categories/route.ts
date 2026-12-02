import { routeParams } from "@/lib/api/params";
import { parseBody } from "@/lib/api/validate";
import { ok, serverError } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/supabase";
import { requireEventAdmin } from "@/lib/auth/rbac";
import { prisma } from "@/lib/db/prisma";
import { writeAuditLog } from "@/lib/services/events/audit";
import {
  categoryWithChairInclude,
  ensureTrackChairRole,
  resolveCategoryChairInput,
  serializeCategory,
} from "@/lib/services/events/categories";
import { categorySchema } from "@/lib/validators/events";

type Ctx = { params: Promise<{ orgId: string; eventId: string }> };

export async function GET(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId } = await routeParams(context);
    // Admins get everything. Any other signed-in user may read the options an
    // author picks from when submitting (same rule as POST /submissions);
    // a missing event still 404s.
    const access = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!access.ok && access.response.status !== 403) return access.response;
    const isAdmin = access.ok;

    const categories = await prisma.category.findMany({
      where: { eventId, orgId },
      include: categoryWithChairInclude,
      orderBy: { sortOrder: "asc" },
    });

    // Track chairs' identities are for organisers only.
    return ok(
      categories.map((c) =>
        isAdmin
          ? serializeCategory(c)
          : { ...serializeCategory(c), chairUserId: null, chair: null },
      ),
    );
  } catch (error) {
    console.error("GET /categories", error);
    return serverError();
  }
}

export async function POST(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId } = await routeParams(context);
    const access = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!access.ok) return access.response;

    const json = await request.json();
    const parsed = parseBody(categorySchema, json);
    if (!parsed.success) return parsed.response;

    const chairResult = await resolveCategoryChairInput(parsed.data);
    if (!chairResult.ok) return chairResult.response;

    const category = await prisma.category.create({
      data: {
        orgId,
        eventId,
        name: parsed.data.name,
        chairUserId: chairResult.chairUserId ?? null,
        sortOrder: parsed.data.sortOrder ?? 0,
      },
      include: categoryWithChairInclude,
    });

    if (category.chairUserId) {
      await ensureTrackChairRole({
        orgId,
        eventId,
        categoryId: category.id,
        chairUserId: category.chairUserId,
        actorId: auth.ctx.user.id,
        invited: chairResult.invited,
      });
    }

    await writeAuditLog({
      orgId,
      eventId,
      actorId: auth.ctx.user.id,
      action: "category.create",
      entity: "Category",
      entityId: category.id,
      after: serializeCategory(category),
    });

    return ok(
      {
        ...serializeCategory(category),
        ...(chairResult.invited ? { chairInvited: true } : {}),
      },
      201,
    );
  } catch (error) {
    console.error("POST /categories", error);
    return serverError(
      error instanceof Error ? error.message : "Internal server error",
    );
  }
}
