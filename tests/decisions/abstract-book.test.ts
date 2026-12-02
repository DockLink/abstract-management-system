import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { htmlToParagraphs, paragraphsToText, decodeEntities } from "@/lib/services/decisions/abstract-book/rich-text";
import { buildSections, formatBookAuthorName, type AbstractBook } from "@/lib/services/decisions/abstract-book/data";
import { renderAbstractBookHtml } from "@/lib/services/decisions/abstract-book/html";
import { renderAbstractBookDocx } from "@/lib/services/decisions/abstract-book/docx";
import { renderAbstractBookPdf, buildAbstractBookPdfDefinition } from "@/lib/services/decisions/abstract-book/pdf";

describe("abstract body rich text (SUB-04 formatting in the book)", () => {
  it("keeps bold, italic, superscript and subscript as runs", () => {
    const [p] = htmlToParagraphs("<p>Serum Na<sup>+</sup> and CO<sub>2</sub> were <strong>raised</strong> in <em>n</em> = 40</p>");
    expect(p).toEqual([
      { text: "Serum Na" },
      { text: "+", sup: true },
      { text: " and CO" },
      { text: "2", sub: true },
      { text: " were " },
      { text: "raised", bold: true },
      { text: " in " },
      { text: "n", italic: true },
      { text: " = 40" },
    ]);
  });

  it("splits paragraphs and line breaks and decodes entities and Greek symbols", () => {
    const paras = htmlToParagraphs("<p>p &lt; 0.05 &amp; 95% CI &plusmn;2</p><p>&alpha;-1 &#946; &#x3bc;g<br>next</p>");
    expect(paragraphsToText(paras)).toBe("p < 0.05 & 95% CI ±2\nα-1 β μg\nnext");
  });

  it("drops unknown tags and empty paragraphs", () => {
    expect(paragraphsToText(htmlToParagraphs('<p><span class="x">a</span></p><p> </p><script>bad()</script>'))).toBe(
      "a\nbad()",
    );
    expect(decodeEntities("&unknown;")).toBe("&unknown;");
  });
});

describe("book model", () => {
  it("orders sections by the submission type and skips empty ones (SUB-02)", () => {
    const sections = buildSections(
      { results: "<p>R</p>", introduction: "<p>I</p>", methods: "", extra_notes: "<p>E</p>" },
      [
        { key: "introduction", label: "Introduction" },
        { key: "methods", label: "Methods" },
        { key: "results", label: "Results" },
      ],
    );
    expect(sections.map((s) => s.label)).toEqual(["Introduction", "Results", "Extra notes"]);
  });

  it("formats author names as surname plus initials", () => {
    expect(formatBookAuthorName("Perera", "A.B.")).toBe("Perera AB");
    expect(formatBookAuthorName(" de Silva ", "K")).toBe("de Silva K");
  });
});

const book: AbstractBook = {
  event: {
    name: "54th Annual Academic Sessions",
    edition: "54th",
    venue: "BMICH, Colombo",
    startsAt: new Date("2027-02-15T03:30:00Z"),
    endsAt: new Date("2027-02-17T12:00:00Z"),
    slug: "aas-2027",
  },
  organisation: { name: "College of Surgeons of Sri Lanka", address: null },
  isDraft: false,
  generatedAt: new Date("2026-12-01T00:00:00Z"),
  totalAbstracts: 2,
  categories: [
    {
      name: "Trauma",
      abstracts: [
        {
          id: "s1",
          refNo: "SLCS27-0001",
          title: 'Outcomes of <script>alert("x")</script> pelvic fractures',
          presentationType: "ORAL",
          submissionTypeName: "Original research",
          authors: [
            { name: "Perera AB", affiliationNos: [1], isPresenting: true },
            { name: "Silva K", affiliationNos: [1, 2], isPresenting: false },
          ],
          affiliations: [
            { number: 1, text: "National Hospital of Sri Lanka" },
            { number: 2, text: "Faculty of Medicine, Colombo" },
          ],
          sections: [
            { label: "Introduction", paragraphs: htmlToParagraphs("<p>Na<sup>+</sup> &plusmn; SD, &alpha; = 0.05</p>") },
          ],
          keywords: ["trauma", "pelvis"],
        },
        {
          id: "s2",
          refNo: "SLCS27-0002",
          title: "Second abstract",
          presentationType: "POSTER",
          submissionTypeName: "Case report",
          authors: [{ name: "Fernando R", affiliationNos: [], isPresenting: true }],
          affiliations: [],
          sections: [{ label: "Case", paragraphs: htmlToParagraphs("<p>Body</p>") }],
          keywords: [],
        },
      ],
    },
  ],
};

describe("abstract book renderers (DEC-10)", () => {
  it("escapes author input in the HTML preview", () => {
    const html = renderAbstractBookHtml(book);
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("<u>Perera AB</u><sup>1</sup>");
    expect(html).toContain("Na<sup>+</sup>");
  });

  it("marks a draft proof", () => {
    expect(renderAbstractBookHtml({ ...book, isDraft: true })).toContain("DRAFT");
  });

  it("produces a Word document", async () => {
    const buf = await renderAbstractBookDocx(book);
    expect(buf.subarray(0, 2).toString()).toBe("PK"); // .docx is a zip
    expect(buf.length).toBeGreaterThan(5000);
  });

  it("produces a PDF with a contents page", async () => {
    const def = buildAbstractBookPdfDefinition(book);
    expect(JSON.stringify(def.content)).toContain('"toc"');
    const buf = await renderAbstractBookPdf(book);
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(5000);
  }, 20000);
});
