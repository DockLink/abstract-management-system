import path from "node:path";
import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { formatDateRange } from "@/lib/dates";
import { presentationLabel, type AbstractBook, type BookAbstract } from "./data";
import type { Paragraph as RichParagraph } from "./rich-text";

/**
 * DEC-10: server-side PDF of the abstract book (pdfmake, no browser needed).
 * Roboto (bundled with pdfmake) covers Latin, Greek and the common medical
 * symbols (± µ ° ≤ ≥ × …) allowed by SUB-04.
 */

const MUTED = "#555555";

type PdfMake = typeof import("pdfmake");
let pdfmakeInstance: PdfMake | null = null;

async function getPdfMake(): Promise<PdfMake> {
  if (pdfmakeInstance) return pdfmakeInstance;
  const mod = (await import("pdfmake")) as unknown as PdfMake & { default?: PdfMake };
  const pdfmake = mod.default ?? mod;
  const fontDir = path.join(process.cwd(), "node_modules", "pdfmake", "fonts", "Roboto");
  pdfmake.setFonts({
    Roboto: {
      normal: path.join(fontDir, "Roboto-Regular.ttf"),
      bold: path.join(fontDir, "Roboto-Medium.ttf"),
      italics: path.join(fontDir, "Roboto-Italic.ttf"),
      bolditalics: path.join(fontDir, "Roboto-MediumItalic.ttf"),
    },
  });
  // Only our bundled fonts may be read from disk; no remote URLs at all.
  pdfmake.setLocalAccessPolicy((p: string) => path.resolve(p).startsWith(fontDir));
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmakeInstance = pdfmake;
  return pdfmake;
}

function richText(paragraph: RichParagraph) {
  return paragraph.map((r) => ({
    text: r.text,
    bold: r.bold,
    italics: r.italic,
    decoration: r.underline ? ("underline" as const) : undefined,
    sup: r.sup,
    sub: r.sub,
  }));
}

function cover(book: AbstractBook): Content[] {
  const dates = formatDateRange(book.event.startsAt, book.event.endsAt);
  const where = [dates, book.event.venue].filter(Boolean).join(" · ");
  const out: Content[] = [{ text: "", margin: [0, 160, 0, 0] }];
  if (book.isDraft) {
    out.push({
      text: "DRAFT — includes accepted abstracts not yet confirmed by registration",
      color: "#B91C1C",
      bold: true,
      alignment: "center",
      margin: [0, 0, 0, 24],
    });
  }
  out.push({ text: book.organisation.name, bold: true, fontSize: 14, alignment: "center", margin: [0, 0, 0, 12] });
  if (book.event.edition) {
    out.push({ text: book.event.edition, fontSize: 16, alignment: "center", margin: [0, 0, 0, 6] });
  }
  out.push(
    { text: book.event.name, bold: true, fontSize: 24, alignment: "center", margin: [0, 0, 0, 36] },
    { text: "Abstract Book", bold: true, fontSize: 18, alignment: "center", margin: [0, 0, 0, 36] },
  );
  if (where) out.push({ text: where, color: MUTED, fontSize: 12, alignment: "center" });
  return out;
}

function abstractBlock(a: BookAbstract, pageBreakBefore: boolean): Content[] {
  const meta = [a.refNo, presentationLabel(a.presentationType), a.submissionTypeName].filter(Boolean).join("  |  ");
  const out: Content[] = [
    {
      text: meta,
      fontSize: 9,
      bold: true,
      color: MUTED,
      margin: [0, 0, 0, 4],
      ...(pageBreakBefore ? { pageBreak: "before" as const } : {}),
    },
    {
      text: a.title,
      style: "abstractTitle",
      tocItem: true,
      tocMargin: [12, 2, 0, 0],
      tocStyle: { fontSize: 9.5 },
    },
  ];

  const authors: Array<Record<string, unknown>> = [];
  a.authors.forEach((author, i) => {
    authors.push({ text: author.name, decoration: author.isPresenting ? "underline" : undefined });
    if (author.affiliationNos.length > 0) authors.push({ text: author.affiliationNos.join(","), sup: true });
    if (i < a.authors.length - 1) authors.push({ text: ", " });
  });
  out.push({ text: authors as unknown as Content[], margin: [0, 0, 0, 4] } as Content);

  if (a.affiliations.length > 0) {
    out.push({
      stack: a.affiliations.map((aff) => ({
        text: [{ text: String(aff.number), sup: true }, { text: aff.text }],
        italics: true,
        color: MUTED,
        fontSize: 9,
      })),
      margin: [0, 0, 0, 10],
    } as Content);
  }

  for (const section of a.sections) {
    section.paragraphs.forEach((p, i) => {
      out.push({
        text: [...(i === 0 ? [{ text: `${section.label}: `, bold: true }] : []), ...richText(p)],
        alignment: "justify",
        margin: [0, 0, 0, 6],
      } as Content);
    });
  }

  if (a.keywords.length > 0) {
    out.push({
      text: [{ text: "Keywords: ", bold: true }, { text: a.keywords.join(", ") }],
      italics: true,
      fontSize: 10,
      margin: [0, 6, 0, 0],
    } as Content);
  }
  return out;
}

export function buildAbstractBookPdfDefinition(book: AbstractBook): TDocumentDefinitions {
  const content: Content[] = [...cover(book)];

  content.push({
    toc: { title: { text: "Contents", style: "heading" }, numberStyle: { fontSize: 9.5 } },
    pageBreak: "before",
  } as Content);

  if (book.totalAbstracts === 0) {
    content.push({ text: "No confirmed abstracts yet.", italics: true, pageBreak: "before" });
  }

  for (const cat of book.categories) {
    content.push({
      text: cat.name,
      style: "heading",
      pageBreak: "before",
      tocItem: true,
      tocStyle: { bold: true, fontSize: 10.5 },
      tocMargin: [0, 8, 0, 0],
    } as Content);
    cat.abstracts.forEach((a, i) => content.push(...abstractBlock(a, i > 0)));
  }

  const headerText = `${book.event.name} — Abstract Book${book.isDraft ? " (DRAFT)" : ""}`;

  return {
    pageSize: "A4",
    pageMargins: [56, 60, 56, 56],
    info: { title: `${book.event.name} — Abstract Book`, author: book.organisation.name },
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.2 },
    styles: {
      heading: { fontSize: 16, bold: true, margin: [0, 0, 0, 14] },
      abstractTitle: { fontSize: 13, bold: true, margin: [0, 0, 0, 6] },
    },
    header: (currentPage: number) =>
      currentPage === 1
        ? null
        : { text: headerText, alignment: "right", fontSize: 8, color: MUTED, margin: [56, 24, 56, 0] },
    // Page numbers count the cover so they match the contents page (no number printed on the cover).
    footer: (currentPage: number) =>
      currentPage === 1
        ? null
        : { text: String(currentPage), alignment: "center", fontSize: 9, margin: [0, 16, 0, 0] },
    content,
  };
}

export async function renderAbstractBookPdf(book: AbstractBook): Promise<Buffer> {
  const pdfmake = await getPdfMake();
  return pdfmake.createPdf(buildAbstractBookPdfDefinition(book)).getBuffer();
}
