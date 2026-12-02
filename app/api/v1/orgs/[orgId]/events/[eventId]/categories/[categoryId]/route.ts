import { routeParams } from "@/lib/api/params";
import { parseBody } from "@/lib/api/validate";
import { notFound, ok, serverError } from "@/lib/api/response";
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
import { updateCategorySchema } from "@/lib/validators/events";

type Ctx = {
  params: Promise<{ orgId: string; eventId: string; categoryId: string }>;
};

export async function PATCH(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId, categoryId } = await routeParams(context);
    const access = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!access.ok) return access.response;

    const existing = await prisma.category.findFirst({
      where: { id: categoryId, eventId, orgId },
      include: categoryWithChairInclude,
    });
    if (!existing) return notFound("Category not found");

    const json = await request.json();
    const parsed = parseBody(updateCategorySchema, json);
    if (!parsed.success) return parsed.response;

    const chairResult = await resolveCategoryChairInput(parsed.data);
    if (!chairResult.ok) return chairResult.response;

    const category = await prisma.category.update({
      where: { id: categoryId },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(chairResult.chairUserId !== undefined
          ? { chairUserId: chairResult.chairUserId }
          : {}),
        ...(parsed.data.sortOrder !== undefined
          ? { sortOrder: parsed.data.sortOrder }
          : {}),
      },
      include: categoryWithChairInclude,
    });

    if (chairResult.chairUserId) {
      await ensureTrackChairRole({
        orgId,
        eventId,
        categoryId: category.id,
        chairUserId: chairResult.chairUserId,
        actorId: auth.ctx.user.id,
        invited: chairResult.invited,
      });
    }

    await writeAuditLog({
      orgId,
      eventId,
      actorId: auth.ctx.user.id,
      action: "category.update",
      entity: "Category",
      entityId: categoryId,
      before: serializeCategory(existing),
      after: serializeCategory(category),
    });

    return ok({
      ...serializeCategory(category),
      ...(chairResult.invited ? { chairInvited: true } : {}),
    });
  } catch (error) {
    console.error("PATCH /categories/:id", error);
    return serverError(
      error instanceof Error ? error.message : "Internal server error",
    );
  }
}

export async function DELETE(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId, categoryId } = await routeParams(context);
    const access = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!access.ok) return access.response;

    const existing = await prisma.category.findFirst({
      where: { id: categoryId, eventId, orgId },
      include: categoryWithChairInclude,
    });
    if (!existing) return notFound("Category not found");

    await prisma.category.delete({ where: { id: categoryId } });

    await writeAuditLog({
      orgId,
      eventId,
      actorId: auth.ctx.user.id,
      action: "category.delete",
      entity: "Category",
      entityId: categoryId,
      before: serializeCategory(existing),
    });

    return ok({ id: categoryId, deleted: true });
  } catch (error) {
    console.error("DELETE /categories/:id", error);
    return serverError();
  }
}
