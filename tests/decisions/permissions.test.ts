import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Permission boundaries for Module 4. Prisma and auth are mocked; these tests
 * pin down who may do what and that every query is scoped to the org/event.
 */

const prismaMock = vi.hoisted(() => ({
  category: { findMany: vi.fn() },
  submission: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  },
  event: { findFirst: vi.fn(), findUnique: vi.fn() },
  auditLog: { create: vi.fn() },
  emailTemplate: { findMany: vi.fn() },
  emailLog: { createManyAndReturn: vi.fn(), findMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));

const rbac = vi.hoisted(() => ({
  requireEventAdmin: vi.fn(),
  requireEventRole: vi.fn(),
}));
vi.mock("@/lib/auth/rbac", () => rbac);

const auth = vi.hoisted(() => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/auth/supabase", () => auth);

const forbiddenResponse = () => new Response(JSON.stringify({ error: { message: "Event admin required" } }), { status: 403 });

import { requireDecisionAccess } from "@/lib/services/decisions/access";
import { setSubmissionsDecision } from "@/lib/services/decisions/decide";
import { confirmSubmissionRegistration, onPresenterRegistrationPaid } from "@/lib/services/decisions/flagging";
import { offerWaitlistSlot, respondToSlot } from "@/lib/services/decisions/slots";
import { POST as releasePost } from "@/app/api/v1/orgs/[orgId]/events/[eventId]/decisions/release/route";
import { POST as cutoffsPost } from "@/app/api/v1/orgs/[orgId]/events/[eventId]/decisions/cutoffs/route";
import { POST as confirmationsPost } from "@/app/api/v1/orgs/[orgId]/events/[eventId]/decisions/confirmations/route";
import { GET as bookGet } from "@/app/api/v1/orgs/[orgId]/events/[eventId]/decisions/export/abstract-book/route";
import { releaseDecisions } from "@/lib/services/decisions/release";
import { POST as emailsPost } from "@/app/api/v1/orgs/[orgId]/events/[eventId]/decisions/emails/route";

const ctx = { user: { id: "u-chair" } } as never;
const params = { params: Promise.resolve({ orgId: "org-A", eventId: "evt-A" }) };
const req = (body?: unknown) =>
  new Request("http://localhost/api", {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });

beforeEach(() => {
  vi.resetAllMocks();
  auth.requireAuth.mockResolvedValue({ ok: true, ctx });
});

describe("decision board access", () => {
  it("event admins see every category and decide", async () => {
    rbac.requireEventAdmin.mockResolvedValue({ ok: true, event: { id: "evt-A" } });
    const res = await requireDecisionAccess(ctx, "org-A", "evt-A");
    expect(res).toMatchObject({ ok: true, access: { isAdmin: true, categoryIds: null, canDecide: true } });
  });

  it("track chairs are limited to their categories and only recommend unless granted", async () => {
    rbac.requireEventAdmin.mockResolvedValue({ ok: false, response: forbiddenResponse() });
    rbac.requireEventRole.mockResolvedValue({
      ok: true,
      event: { id: "evt-A" },
      eventRole: { role: "TRACK_CHAIR", categoryIds: ["cat-1"], canMakeFinalDecisions: false },
    });
    prismaMock.category.findMany.mockResolvedValue([{ id: "cat-2" }]);

    const res = await requireDecisionAccess(ctx, "org-A", "evt-A");
    expect(res).toMatchObject({ ok: true, access: { isAdmin: false, canDecide: false } });
    if (res.ok) expect(res.access.categoryIds?.sort()).toEqual(["cat-1", "cat-2"]);
    expect(prismaMock.category.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ orgId: "org-A", eventId: "evt-A" }) }),
    );
  });

  it("anyone else is refused", async () => {
    rbac.requireEventAdmin.mockResolvedValue({ ok: false, response: forbiddenResponse() });
    rbac.requireEventRole.mockResolvedValue({ ok: false, response: forbiddenResponse() });
    const res = await requireDecisionAccess(ctx, "org-A", "evt-A");
    expect(res.ok).toBe(false);
  });
});

describe("recording decisions", () => {
  it("a chair without final-decision rights records a recommendation, scoped to their categories", async () => {
    prismaMock.submission.findMany.mockResolvedValue([{ id: "s1", decisionReleasedAt: null }]);
    prismaMock.submission.updateMany.mockResolvedValue({ count: 1 });

    const res = await setSubmissionsDecision(
      "org-A",
      "evt-A",
      { event: {} as never, isAdmin: false, categoryIds: ["cat-1"], canDecide: false },
      "u-chair",
      ["s1", "s-other-org"],
      "ACCEPT_ORAL",
    );

    expect(res).toEqual({ updatedCount: 1, isRecommendationOnly: true });
    const where = prismaMock.submission.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ orgId: "org-A", eventId: "evt-A", categoryId: { in: ["cat-1"] } });
    expect(where.status.in).not.toContain("DRAFT");
    expect(where.status.in).not.toContain("WITHDRAWN");
    const data = prismaMock.submission.updateMany.mock.calls[0][0].data;
    expect(data).toHaveProperty("chairRecommendation", "ACCEPT_ORAL");
    expect(data).not.toHaveProperty("decision");
  });

  it("released decisions cannot be changed", async () => {
    prismaMock.submission.findMany.mockResolvedValue([{ id: "s1", decisionReleasedAt: new Date() }]);
    const res = await setSubmissionsDecision(
      "org-A",
      "evt-A",
      { event: {} as never, isAdmin: true, categoryIds: null, canDecide: true },
      "u-admin",
      ["s1"],
      "REJECT",
    );
    expect(res.updatedCount).toBe(0);
    expect(prismaMock.submission.updateMany).not.toHaveBeenCalled();
  });
});

describe("admin-only actions refuse track chairs (DEC-03, DEC-04, DEC-08, DEC-09, DEC-10)", () => {
  beforeEach(() => {
    rbac.requireEventAdmin.mockResolvedValue({ ok: false, response: forbiddenResponse() });
  });

  it("release", async () => {
    const res = await releasePost(req({ sendEmails: false }), params);
    expect(res.status).toBe(403);
    expect(prismaMock.submission.findMany).not.toHaveBeenCalled();
  });

  it("cut-offs", async () => {
    expect((await cutoffsPost(req({ mode: "apply" }), params)).status).toBe(403);
  });

  it("confirmations and waitlist offers", async () => {
    expect((await confirmationsPost(req({ action: "confirm", submissionIds: ["s1"] }), params)).status).toBe(403);
    expect((await confirmationsPost(req({ action: "flag_unregistered" }), params)).status).toBe(403);
  });

  it("abstract book export", async () => {
    expect((await bookGet(req(), params)).status).toBe(403);
  });

  it("email retry", async () => {
    expect((await emailsPost(req({}), params)).status).toBe(403);
  });

  it("unauthenticated requests stop before any role check", async () => {
    auth.requireAuth.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await releasePost(req({}), params)).status).toBe(401);
    expect(rbac.requireEventAdmin).not.toHaveBeenCalled();
  });
});

describe("confirmation is scoped to the event (DEC-09)", () => {
  it("never touches a submission from another org or event", async () => {
    prismaMock.submission.findFirst.mockResolvedValue(null);
    const res = await confirmSubmissionRegistration({ orgId: "org-A", eventId: "evt-A", submissionId: "s-from-org-B" });
    expect(res.success).toBe(false);
    expect(prismaMock.submission.findFirst.mock.calls[0][0].where).toMatchObject({
      id: "s-from-org-B",
      orgId: "org-A",
      eventId: "evt-A",
    });
    expect(prismaMock.submission.updateMany).not.toHaveBeenCalled();
  });

  it("confirms an accepted abstract once and is idempotent", async () => {
    prismaMock.submission.findFirst.mockResolvedValueOnce({ id: "s1", status: "ACCEPTED" });
    prismaMock.submission.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await confirmSubmissionRegistration({ orgId: "org-A", eventId: "evt-A", submissionId: "s1" })).toEqual({
      success: true,
      alreadyConfirmed: false,
    });
    prismaMock.submission.findFirst.mockResolvedValueOnce({ id: "s1", status: "CONFIRMED" });
    expect(await confirmSubmissionRegistration({ orgId: "org-A", eventId: "evt-A", submissionId: "s1" })).toEqual({
      success: true,
      alreadyConfirmed: true,
    });
  });

  it("does not confirm rejected or waitlisted abstracts", async () => {
    prismaMock.submission.findFirst.mockResolvedValue({ id: "s1", status: "WAITLISTED" });
    expect((await confirmSubmissionRegistration({ orgId: "org-A", eventId: "evt-A", submissionId: "s1" })).success).toBe(false);
  });

  it("the payment hook matches the presenting author's email within the event only", async () => {
    prismaMock.submission.findMany.mockResolvedValue([{ id: "s1" }]);
    prismaMock.submission.findFirst.mockResolvedValue({ id: "s1", status: "ACCEPTED" });
    prismaMock.submission.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.auditLog.create.mockResolvedValue({});

    const res = await onPresenterRegistrationPaid({
      orgId: "org-A",
      eventId: "evt-A",
      delegateEmail: " Presenter@X.lk ",
      actorId: "u-finance",
    });
    expect(res.confirmedSubmissionIds).toEqual(["s1"]);
    const where = prismaMock.submission.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ orgId: "org-A", eventId: "evt-A", status: "ACCEPTED" });
    expect(where.authors.some).toMatchObject({ isPresenting: true, email: { equals: "Presenter@X.lk", mode: "insensitive" } });
    expect(prismaMock.auditLog.create).toHaveBeenCalledOnce();
  });
});

describe("slots and the waitlist (DEC-08)", () => {
  it("only the submitter of a released, accepted abstract can respond", async () => {
    prismaMock.submission.findFirst.mockResolvedValueOnce({
      id: "s1",
      submitterId: "someone-else",
      status: "ACCEPTED",
      decisionReleasedAt: new Date(),
    });
    await expect(
      respondToSlot({ orgId: "org-A", eventId: "evt-A", submissionId: "s1", userId: "u1", response: "CONFIRMED" }),
    ).rejects.toThrow(/Only the submitter/);

    prismaMock.submission.findFirst.mockResolvedValueOnce({
      id: "s1",
      submitterId: "u1",
      status: "ACCEPTED",
      decisionReleasedAt: null,
    });
    await expect(
      respondToSlot({ orgId: "org-A", eventId: "evt-A", submissionId: "s1", userId: "u1", response: "CONFIRMED" }),
    ).rejects.toThrow(/accepted abstract/);
  });

  it("a declined slot can be offered only once", async () => {
    prismaMock.submission.findFirst
      .mockResolvedValueOnce({
        id: "w1",
        status: "WAITLISTED",
        decisionReleasedAt: new Date(),
        authors: [],
        submitter: { email: "w@x.lk", fullName: null },
      })
      .mockResolvedValueOnce({ id: "d1", slotResponse: "DECLINED", presentationType: "ORAL" })
      .mockResolvedValueOnce({ refNo: "SLCS27-0009" });
    prismaMock.event.findFirst.mockResolvedValue({ id: "evt-A", name: "E", slug: "e", organisation: { slug: "o" } });

    await expect(
      offerWaitlistSlot({ orgId: "org-A", eventId: "evt-A", waitlistedSubmissionId: "w1", declinedSubmissionId: "d1" }),
    ).rejects.toThrow(/already offered to SLCS27-0009/);
    expect(prismaMock.submission.updateMany).not.toHaveBeenCalled();
  });

  it("an unreleased waitlisted abstract cannot be promoted", async () => {
    prismaMock.submission.findFirst.mockResolvedValueOnce({
      id: "w1",
      status: "WAITLISTED",
      decisionReleasedAt: null,
      authors: [],
      submitter: { email: "w@x.lk", fullName: null },
    });
    prismaMock.event.findFirst.mockResolvedValue({ id: "evt-A", name: "E", slug: "e", organisation: { slug: "o" } });
    await expect(
      offerWaitlistSlot({ orgId: "org-A", eventId: "evt-A", waitlistedSubmissionId: "w1", presentationType: "POSTER" }),
    ).rejects.toThrow(/released waitlisted/);
  });
});

describe("releasing decisions (DEC-04, DEC-07)", () => {
  const event = { id: "evt-A", name: "AAS", slug: "aas", settings: {}, registrationCloseAt: null, organisation: { slug: "slcs", name: "SLCS" } };
  const sub = (id: string, decision: string, categoryId = "cat-1") => ({
    id,
    refNo: id,
    title: "T",
    status: "UNDER_REVIEW",
    decision,
    decisionNote: null,
    presentationType: null,
    categoryId,
    authors: [{ surname: "Perera", initials: "A", email: "a@x.lk", isPresenting: true }],
    submitter: { id: "u1", email: "a@x.lk", fullName: null },
    reviewAssignments: [],
  });

  it("refuses to release revisions without a deadline, before changing anything", async () => {
    prismaMock.event.findFirst.mockResolvedValue(event);
    prismaMock.submission.findMany.mockResolvedValue([sub("s1", "ACCEPT_ORAL"), sub("s2", "REVISIONS_REQUESTED")]);
    await expect(
      releaseDecisions({ orgId: "org-A", eventId: "evt-A", includeReviewerComments: false, sendEmails: false, actorId: "u" }),
    ).rejects.toThrow(/revision deadline/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("releases one category only, scoped to the org and event", async () => {
    prismaMock.event.findFirst.mockResolvedValue(event);
    prismaMock.submission.findMany.mockResolvedValue([sub("s1", "ACCEPT_ORAL")]);
    prismaMock.$transaction.mockResolvedValue([]);
    const res = await releaseDecisions({
      orgId: "org-A",
      eventId: "evt-A",
      categoryId: "cat-1",
      includeReviewerComments: false,
      sendEmails: false,
      actorId: "u",
    });
    expect(res.releasedCount).toBe(1);
    expect(prismaMock.submission.findMany.mock.calls[0][0].where).toMatchObject({
      orgId: "org-A",
      eventId: "evt-A",
      categoryId: "cat-1",
      decisionReleasedAt: null,
    });
  });
});
