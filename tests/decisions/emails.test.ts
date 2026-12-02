import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

const batchSend = vi.fn();
vi.mock("resend", () => ({
  Resend: class {
    batch = { send: batchSend };
  },
}));

import {
  DEFAULT_DECISION_TEMPLATES,
  DECISION_MERGE_FIELDS,
  isKnownTemplateKey,
  renderEmail,
} from "@/lib/services/decisions/emails";
import { decisionRecipients, eventLinks } from "@/lib/services/decisions/notify";
import { formatFrom, sendEmails } from "@/lib/email/transport";

describe("decision email templates (DEC-05)", () => {
  it("offers every merge field the spec lists", () => {
    const keys = DECISION_MERGE_FIELDS.map((f) => f.key);
    for (const k of [
      "author_name",
      "abstract_title",
      "ref_no",
      "presentation_type",
      "registration_url",
      "deadline",
      "registration_deadline",
    ]) {
      expect(keys).toContain(k);
    }
  });

  it("has a template per outcome and only known keys are editable", () => {
    for (const k of [
      "decision.accept_oral",
      "decision.accept_poster",
      "decision.reject",
      "decision.revisions_requested",
      "decision.waitlist",
    ]) {
      expect(isKnownTemplateKey(k)).toBe(true);
    }
    expect(isKnownTemplateKey("decision.anything")).toBe(false);
  });

  it("the reviewer template carries no author fields (blind review)", () => {
    const tpl = DEFAULT_DECISION_TEMPLATES.find((t) => t.key === "review.revision_resubmitted")!;
    expect(tpl.audience).toBe("reviewer");
    expect(tpl.body).not.toMatch(/\{author_name\}/);
  });

  it("fills merge fields, keeps unknown ones visible and drops empty optional blocks", () => {
    const out = renderEmail(
      { subject: "Decision {ref_no}\n{decision}", body: "Dear {author_name},\n\n{reviewer_comments}\n\n\n{typo_field}\nBye" },
      { ref_no: "SLOA26-0042", decision: "Accept oral", author_name: "A.B. Perera", reviewer_comments: "" },
    );
    expect(out.subject).toBe("Decision SLOA26-0042 Accept oral");
    expect(out.body).toBe("Dear A.B. Perera,\n\n{typo_field}\nBye");
  });

  it("does not treat $ patterns in values as replacement tokens", () => {
    const out = renderEmail({ subject: "x", body: "{abstract_title}" }, { abstract_title: "Cost $& benefit $1" });
    expect(out.body).toBe("Cost $& benefit $1");
  });
});

describe("decision recipients", () => {
  it("emails the presenting author and the submitter once each", () => {
    const r = decisionRecipients({
      authors: [
        { surname: "Silva", initials: "K", email: "k@x.lk", isPresenting: false },
        { surname: "Perera", initials: "A.B.", email: "AB@x.lk", isPresenting: true },
      ],
      submitter: { email: "ab@x.lk", fullName: "Dr Perera" },
    });
    expect(r.authorName).toBe("A.B. Perera");
    expect(r.emails).toEqual(["AB@x.lk"]);
  });

  it("builds dashboard and registration links", () => {
    expect(eventLinks("https://ams.lk", "slcs", "aas-2026")).toMatchObject({
      dashboardUrl: "https://ams.lk/slcs/aas-2026/my-submissions",
      registrationUrl: "https://ams.lk/slcs/aas-2026/register",
    });
  });
});

describe("email transport (GEN-03)", () => {
  const env = { ...process.env };
  beforeEach(() => {
    batchSend.mockReset();
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it("reports NOT_CONFIGURED without credentials and never calls the provider", async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM_ADDRESS;
    const out = await sendEmails([{ to: "a@x.lk", subject: "s", text: "t" }]);
    expect(out).toEqual([{ status: "NOT_CONFIGURED", error: expect.stringContaining("RESEND_API_KEY") }]);
    expect(batchSend).not.toHaveBeenCalled();
  });

  it("sends in batches of 100 and maps provider ids in order", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM_ADDRESS = "no-reply@mail.ams.lk";
    batchSend.mockImplementation(async (msgs: unknown[]) => ({
      data: { data: msgs.map((_, i) => ({ id: `id-${i}` })) },
      error: null,
    }));
    const emails = Array.from({ length: 150 }, (_, i) => ({
      to: `u${i}@x.lk`,
      subject: "s",
      text: "t",
      fromName: 'Event "<2026>"',
    }));
    const out = await sendEmails(emails);
    expect(batchSend).toHaveBeenCalledTimes(2);
    expect(batchSend.mock.calls[0][0]).toHaveLength(100);
    expect(batchSend.mock.calls[0][0][0].from).toBe('"Event 2026" <no-reply@mail.ams.lk>');
    expect(out).toHaveLength(150);
    expect(out[149]).toEqual({ status: "SENT", providerMessageId: "id-49" });
  });

  it("turns provider errors and exceptions into FAILED outcomes", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM_ADDRESS = "no-reply@mail.ams.lk";
    batchSend.mockResolvedValueOnce({ data: null, error: { message: "domain not verified" } });
    batchSend.mockRejectedValueOnce(new Error("network down"));
    const first = await sendEmails([{ to: "a@x.lk", subject: "s", text: "t" }]);
    const second = await sendEmails([{ to: "a@x.lk", subject: "s", text: "t" }]);
    expect(first[0]).toEqual({ status: "FAILED", error: "domain not verified" });
    expect(second[0]).toEqual({ status: "FAILED", error: "network down" });
  });

  it("formats the From header safely", () => {
    expect(formatFrom(null, "a@b.lk")).toBe("a@b.lk");
    expect(formatFrom("College\r\nBcc: x", "a@b.lk")).toBe('"CollegeBcc: x" <a@b.lk>');
  });
});
