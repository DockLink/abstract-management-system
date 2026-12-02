import { EventRoleType } from "@/app/generated/prisma/client";
import { badRequest } from "@/lib/api/response";
import { prisma } from "@/lib/db/prisma";
import { resolveOrInviteUser } from "@/lib/services/auth/invite";
import { writeAuditLog } from "@/lib/services/events/audit";
import { serializeEventRole } from "@/lib/services/events/roles";

export const categoryWithChairInclude = {
  chair: {
    select: { id: true, email: true, fullName: true },
  },
} as const;

export function serializeCategory(c: {
  id: string;
  orgId: string;
  eventId: string;
  name: string;
  chairUserId: string | null;
  chair?: { id: string; email: string; fullName: string | null } | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: c.id,
    orgId: c.orgId,
    eventId: c.eventId,
    name: c.name,
    chairUserId: c.chairUserId,
    ...(c.chair !== undefined ? { chair: c.chair } : {}),
    sortOrder: c.sortOrder,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export async function resolveCategoryChairInput(input: {
  chairUserId?: string | null;
  chairEmail?: string | null;
  chairName?: string | null;
}): Promise<
  | { ok: true; chairUserId: string | null | undefined; invited: boolean }
  | { ok: false; response: Response }
> {
  const email = input.chairEmail?.trim();
  if (email) {
    const { user, invited } = await resolveOrInviteUser({
      email,
      fullName: input.chairName?.trim() || undefined,
    });
    return { ok: true, chairUserId: user.id, invited };
  }

  if (input.chairEmail === null && input.chairUserId === undefined) {
    return { ok: true, chairUserId: null, invited: false };
  }

  if (input.chairUserId !== undefined) {
    if (input.chairUserId === null) {
      return { ok: true, chairUserId: null, invited: false };
    }
    const chair = await prisma.user.findUnique({
      where: { id: input.chairUserId },
      select: { id: true },
    });
    if (!chair) {
      return {
        ok: false,
        response: badRequest("chairUserId does not match a known user"),
      };
    }
    return { ok: true, chairUserId: input.chairUserId, invited: false };
  }

  return { ok: true, chairUserId: undefined, invited: false };
}

/**
 * Ensures a user assigned as a track's chair has TRACK_CHAIR (or existing
 * EVENT_ADMIN) access on the event and includes this category in their track list.
 */
export async function ensureTrackChairRole(input: {
  orgId: string;
  eventId: string;
  categoryId: string;
  chairUserId: string;
  actorId: string;
  invited: boolean;
}) {
  const existingRoles = await prisma.eventRole.findMany({
    where: {
      eventId: input.eventId,
      userId: input.chairUserId,
      role: { in: [EventRoleType.EVENT_ADMIN, EventRoleType.TRACK_CHAIR] },
    },
    include: {
      user: { select: { id: true, email: true, fullName: true } },
    },
  });

  const trackChairRole = existingRoles.find(
    (r) => r.role === EventRoleType.TRACK_CHAIR,
  );
  if (trackChairRole) {
    if (!trackChairRole.categoryIds.includes(input.categoryId)) {
      const updated = await prisma.eventRole.update({
        where: { id: trackChairRole.id },
        data: {
          categoryIds: [...trackChairRole.categoryIds, input.categoryId],
        },
        include: {
          user: { select: { id: true, email: true, fullName: true } },
        },
      });
      await writeAuditLog({
        orgId: input.orgId,
        eventId: input.eventId,
        actorId: input.actorId,
        action: "event_role.update",
        entity: "EventRole",
        entityId: updated.id,
        before: serializeEventRole(trackChairRole),
        after: serializeEventRole(updated),
      });
    }
    return;
  }

  if (existingRoles.some((r) => r.role === EventRoleType.EVENT_ADMIN)) {
    return;
  }

  const created = await prisma.eventRole.upsert({
    where: {
      eventId_userId_role: {
        eventId: input.eventId,
        userId: input.chairUserId,
        role: EventRoleType.TRACK_CHAIR,
      },
    },
    create: {
      eventId: input.eventId,
      userId: input.chairUserId,
      role: EventRoleType.TRACK_CHAIR,
      categoryIds: [input.categoryId],
    },
    update: {},
    include: {
      user: { select: { id: true, email: true, fullName: true } },
    },
  });

  await writeAuditLog({
    orgId: input.orgId,
    eventId: input.eventId,
    actorId: input.actorId,
    action: "event_role.invite",
    entity: "EventRole",
    entityId: created.id,
    after: { ...serializeEventRole(created), invited: input.invited },
  });
}
