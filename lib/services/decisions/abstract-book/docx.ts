import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  TextRun,
} from "docx";
import { formatDateRange } from "@/lib/dates";
import { presentationLabel, type AbstractBook, type BookAbstract } from "./data";
import type { Paragraph as RichParagraph, TextRunSpec } from "./rich-text";

const FONT = "Calibri";
const BODY_SIZE = 22; // 11pt (half-points)
const MUTED = "555555";

function runsFor(paragraph: RichParagraph, size = BODY_SIZE): TextRun[] {
  return paragraph.map(
    (r: TextRunSpec) =>
      new TextRun({
        text: r.text,
        bold: r.bold,
        italics: r.italic,
        underline: r.underline ? {} : undefined,
        superScript: r.sup,
        subScript: r.sub,
        size,
        font: FONT,
      }),
  );
}

function coverPage(book: AbstractBook): Paragraph[] {
  const dates = formatDateRange(book.event.startsAt, book.event.endsAt);
  const lines: Paragraph[] = [new Paragraph({ spacing: { before: 2400 } })];

  if (book.isDraft) {
    lines.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 400 },
        children: [
          new TextRun({
            text: "DRAFT — includes accepted abstracts not yet confirmed by registration",
            bold: true,
            color: "B91C1C",
            size: 20,
            font: FONT,
          }),
        ],
      }),
    );
  }

  lines.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [new TextRun({ text: book.organisation.name, bold: true, size: 28, font: FONT })],
    }),
  );
  if (book.event.edition) {
    lines.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [new TextRun({ text: book.event.edition, size: 32, font: FONT })],
      }),
    );
  }
  lines.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 600 },
      children: [new TextRun({ text: book.event.name, bold: true, size: 44, font: FONT })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 600 },
      children: [new TextRun({ text: "Abstract Book", bold: true, size: 36, font: FONT })],
    }),
  );
  const where = [dates, book.event.venue].filter(Boolean).join(" · ");
  if (where) {
    lines.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: where, size: 24, color: MUTED, font: FONT })],
      }),
    );
  }
  return lines;
}

function contents(book: AbstractBook): Paragraph[] {
  const out: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 300 },
      children: [new TextRun({ text: "Contents", bold: true, size: 32, font: FONT })],
    }),
  ];
  for (const cat of book.categories) {
    out.push(
      new Paragraph({
        spacing: { before: 240, after: 120 },
        keepNext: true,
        children: [new TextRun({ text: cat.name, bold: true, size: 24, font: FONT })],
      }),
    );
    for (const a of cat.abstracts) {
      out.push(
        new Paragraph({
          spacing: { after: 80 },
          indent: { left: 360, hanging: 360 },
          children: [
            new TextRun({ text: `${a.refNo}   `, bold: true, size: 20, font: FONT }),
            new TextRun({ text: a.title, size: 20, font: FONT }),
          ],
        }),
      );
    }
  }
  return out;
}

function abstractBlock(a: BookAbstract, pageBreakBefore: boolean): Paragraph[] {
  const out: Paragraph[] = [];
  const meta = [a.refNo, presentationLabel(a.presentationType), a.submissionTypeName].filter(Boolean).join("  |  ");

  out.push(
    new Paragraph({
      pageBreakBefore,
      keepNext: true,
      spacing: { after: 80 },
      children: [new TextRun({ text: meta, bold: true, size: 18, color: MUTED, font: FONT })],
    }),
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      keepNext: true,
      spacing: { after: 160 },
      children: [new TextRun({ text: a.title, bold: true, size: 26, font: FONT, color: "000000" })],
    }),
  );

  // Authors: presenter underlined, affiliation numbers as superscripts (SUB-06).
  const authorRuns: TextRun[] = [];
  a.authors.forEach((author, i) => {
    authorRuns.push(
      new TextRun({
        text: author.name,
        underline: author.isPresenting ? {} : undefined,
        size: BODY_SIZE,
        font: FONT,
      }),
    );
    if (author.affiliationNos.length > 0) {
      authorRuns.push(
        new TextRun({ text: author.affiliationNos.join(","), superScript: true, size: BODY_SIZE, font: FONT }),
      );
    }
    if (i < a.authors.length - 1) authorRuns.push(new TextRun({ text: ", ", size: BODY_SIZE, font: FONT }));
  });
  out.push(new Paragraph({ keepNext: true, spacing: { after: 100 }, children: authorRuns }));

  a.affiliations.forEach((aff, i) => {
    out.push(
      new Paragraph({
        keepNext: true,
        spacing: { after: i === a.affiliations.length - 1 ? 200 : 0 },
        children: [
          new TextRun({ text: String(aff.number), superScript: true, size: 18, font: FONT, italics: true }),
          new TextRun({ text: aff.text, size: 18, italics: true, color: MUTED, font: FONT }),
        ],
      }),
    );
  });

  for (const section of a.sections) {
    section.paragraphs.forEach((p, i) => {
      out.push(
        new Paragraph({
          alignment: AlignmentType.JUSTIFIED,
          spacing: { after: 120 },
          children: [
            ...(i === 0 ? [new TextRun({ text: `${section.label}: `, bold: true, size: BODY_SIZE, font: FONT })] : []),
            ...runsFor(p),
          ],
        }),
      );
    });
  }

  if (a.keywords.length > 0) {
    out.push(
      new Paragraph({
        spacing: { before: 120 },
        children: [
          new TextRun({ text: "Keywords: ", bold: true, italics: true, size: 20, font: FONT }),
          new TextRun({ text: a.keywords.join(", "), italics: true, size: 20, font: FONT }),
        ],
      }),
    );
  }
  return out;
}

export async function renderAbstractBookDocx(book: AbstractBook): Promise<Buffer> {
  const body: Paragraph[] = [...contents(book)];

  for (const cat of book.categories) {
    body.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: true,
        spacing: { after: 300 },
        children: [new TextRun({ text: cat.name, bold: true, size: 32, font: FONT })],
      }),
    );
    // One abstract per page; the first shares the page with the category heading.
    cat.abstracts.forEach((a, i) => body.push(...abstractBlock(a, i > 0)));
  }

  if (book.totalAbstracts === 0) {
    body.push(
      new Paragraph({
        children: [new TextRun({ text: "No confirmed abstracts yet.", italics: true, font: FONT })],
      }),
    );
  }

  const headerText = `${book.event.name} — Abstract Book${book.isDraft ? " (DRAFT)" : ""}`;

  const doc = new Document({
    creator: book.organisation.name,
    title: `${book.event.name} — Abstract Book`,
    styles: { default: { document: { run: { font: FONT, size: BODY_SIZE } } } },
    sections: [
      { children: coverPage(book) },
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ text: headerText, size: 16, color: MUTED, font: FONT })],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, font: FONT })],
              }),
            ],
          }),
        },
        properties: { page: { pageNumbers: { start: 1 } } },
        children: body,
      },
    ],
  });

  return Packer.toBuffer(doc);
}
