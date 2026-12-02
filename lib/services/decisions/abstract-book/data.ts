import { prisma } from "@/lib/db/prisma";
import { SubmissionStatus } from "@/app/generated/prisma/client";
import { htmlToParagraphs, type Paragraph } from "./rich-text";

/**
 * DEC-10: the abstract book model shared by the Word, PDF and HTML renderers.
 * Only Confirmed abstracts go in the book; `includeAccepted` adds accepted
 * (unpaid) ones for a draft proof, and the output is then marked DRAFT.
 */

export interface BookAuthor {
  /** Surname plus initials, as local guidelines ask, e.g. "Perera AB". */
  name: string;
  affiliationNos: number[];
  isPresenting: boolean;
}

export interface BookSection {
  label: string;
  paragraphs: Paragraph[];
}

export interface BookAbstract {
  id: string;
  refNo: string;
  title: string;
  presentationType: "ORAL" | "POSTER" | null;
  submissionTypeName: string;
  authors: BookAuthor[];
  affiliations: Array<{ number: number; text: string }>;
  sections: BookSection[];
  keywords: string[];
}

export interface BookCategory {
  name: string;
  abstracts: BookAbstract[];
}

export interface AbstractBook {
  event: {
    name: string;
    edition: string | null;
    venue: string | null;
    startsAt: Date | null;
    endsAt: Date | null;
    slug: string;
  };
  organisation: { name: string; address: string | null };
  isDraft: boolean;
  generatedAt: Date;
  totalAbstracts: number;
  categories: BookCategory[];
}

type SectionConfig = { key: string; label: string };

function readSectionConfig(raw: unknown): SectionConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is { key: unknown; label: unknown } => !!s && typeof s === "object")
    .map((s) => ({ key: String(s.key ?? ""), label: String(s.label ?? s.key ?? "") }))
    .filter((s) => s.key);
}

function humanise(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Orders the body sections by the submission type's configuration (SUB-02),
 * then any extra keys, dropping empty sections.
 */
export function buildSections(body: unknown, sectionConfig: unknown): BookSection[] {
  const values = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const config = readSectionConfig(sectionConfig);
  const known = new Set(config.map((c) => c.key));
  const ordered: SectionConfig[] = [
    ...config,
    ...Object.keys(values)
      .filter((k) => !known.has(k))
      .map((k) => ({ key: k, label: humanise(k) })),
  ];

  const sections: BookSection[] = [];
  for (const { key, label } of ordered) {
    const html = values[key];
    if (typeof html !== "string") continue;
    const paragraphs = htmlToParagraphs(html);
    if (paragraphs.length === 0) continue;
    sections.push({ label, paragraphs });
  }
  return sections;
}

export function formatBookAuthorName(surname: string, initials: string): string {
  return `${surname.trim()} ${initials.replace(/[.\s]+/g, "").trim()}`.trim();
}

const PRESENTATION_ORDER: Record<string, number> = { ORAL: 0, POSTER: 1 };

export async function loadAbstractBook(
  orgId: string,
  eventId: string,
  options: { includeAccepted?: boolean } = {},
): Promise<AbstractBook> {
  const event = await prisma.event.findFirst({
    where: { id: eventId, orgId, deletedAt: null },
    include: { organisation: { select: { name: true, address: true } } },
  });
  if (!event) throw new Error("Event not found");

  const statuses: SubmissionStatus[] = [SubmissionStatus.CONFIRMED];
  if (options.includeAccepted) statuses.push(SubmissionStatus.ACCEPTED);

  const submissions = await prisma.submission.findMany({
    where: { orgId, eventId, deletedAt: null, status: { in: statuses } },
    include: {
      category: { select: { name: true, sortOrder: true } },
      submissionType: { select: { name: true, sections: true } },
      authors: { orderBy: { sortOrder: "asc" } },
      affiliations: { orderBy: { number: "asc" } },
    },
  });

  submissions.sort((a, b) => {
    const ca = a.category?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    const cb = b.category?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    const na = a.category?.name ?? "";
    const nb = b.category?.name ?? "";
    if (na !== nb) return na.localeCompare(nb);
    const pa = PRESENTATION_ORDER[a.presentationType ?? ""] ?? 2;
    const pb = PRESENTATION_ORDER[b.presentationType ?? ""] ?? 2;
    if (pa !== pb) return pa - pb;
    return (a.refNo ?? "").localeCompare(b.refNo ?? "", undefined, { numeric: true });
  });

  const categories: BookCategory[] = [];
  for (const s of submissions) {
    const name = s.category?.name ?? "General";
    let cat = categories[categories.length - 1];
    if (!cat || cat.name !== name) {
      cat = { name, abstracts: [] };
      categories.push(cat);
    }
    cat.abstracts.push({
      id: s.id,
      refNo: s.refNo ?? "",
      title: s.title.trim(),
      presentationType:
        s.presentationType === "ORAL" || s.presentationType === "POSTER" ? s.presentationType : null,
      submissionTypeName: s.submissionType.name,
      authors: s.authors.map((a) => ({
        name: formatBookAuthorName(a.surname, a.initials),
        affiliationNos: [...a.affiliationNos].sort((x, y) => x - y),
        isPresenting: a.isPresenting,
      })),
      affiliations: s.affiliations.map((af) => ({ number: af.number, text: af.text.trim() })),
      sections: buildSections(s.abstractBody, s.submissionType.sections),
      keywords: s.keywords.filter((k) => k.trim()),
    });
  }

  return {
    event: {
      name: event.name,
      edition: event.edition,
      venue: event.venue,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      slug: event.slug,
    },
    organisation: { name: event.organisation.name, address: event.organisation.address },
    isDraft: !!options.includeAccepted,
    generatedAt: new Date(),
    totalAbstracts: submissions.length,
    categories,
  };
}

export function presentationLabel(type: BookAbstract["presentationType"]): string | null {
  if (type === "ORAL") return "Oral presentation";
  if (type === "POSTER") return "Poster presentation";
  return null;
}
