import { formatDateRange } from "@/lib/dates";
import { presentationLabel, type AbstractBook, type BookAbstract } from "./data";
import type { Paragraph as RichParagraph } from "./rich-text";

/**
 * Browser preview of the abstract book. Every value from the database is
 * HTML-escaped: titles and names are author input.
 */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function richHtml(p: RichParagraph): string {
  return p
    .map((r) => {
      let html = escapeHtml(r.text);
      if (r.sup) html = `<sup>${html}</sup>`;
      if (r.sub) html = `<sub>${html}</sub>`;
      if (r.underline) html = `<u>${html}</u>`;
      if (r.italic) html = `<em>${html}</em>`;
      if (r.bold) html = `<strong>${html}</strong>`;
      return html;
    })
    .join("");
}

function abstractHtml(a: BookAbstract): string {
  const meta = [a.refNo, presentationLabel(a.presentationType), a.submissionTypeName]
    .filter(Boolean)
    .map((m) => escapeHtml(m as string))
    .join(" &nbsp;|&nbsp; ");
  const authors = a.authors
    .map((au) => {
      const name = escapeHtml(au.name);
      const sup = au.affiliationNos.length ? `<sup>${au.affiliationNos.join(",")}</sup>` : "";
      return `${au.isPresenting ? `<u>${name}</u>` : name}${sup}`;
    })
    .join(", ");
  const affiliations = a.affiliations
    .map((af) => `<div><sup>${af.number}</sup>${escapeHtml(af.text)}</div>`)
    .join("");
  const body = a.sections
    .map((s) =>
      s.paragraphs
        .map((p, i) => `<p>${i === 0 ? `<strong>${escapeHtml(s.label)}:</strong> ` : ""}${richHtml(p)}</p>`)
        .join(""),
    )
    .join("");
  const keywords = a.keywords.length
    ? `<p class="keywords"><strong>Keywords:</strong> ${escapeHtml(a.keywords.join(", "))}</p>`
    : "";

  return `<article class="abstract" id="a-${escapeHtml(a.id)}">
  <div class="meta">${meta}</div>
  <h3>${escapeHtml(a.title)}</h3>
  <div class="authors">${authors}</div>
  <div class="affiliations">${affiliations}</div>
  <div class="body">${body}</div>
  ${keywords}
</article>`;
}

export function renderAbstractBookHtml(book: AbstractBook): string {
  const dates = formatDateRange(book.event.startsAt, book.event.endsAt);
  const where = [dates, book.event.venue].filter(Boolean).map((v) => escapeHtml(v as string)).join(" · ");
  const title = `${escapeHtml(book.event.name)} — Abstract Book`;

  const toc = book.categories
    .map(
      (c) => `<h3>${escapeHtml(c.name)}</h3><ol>${c.abstracts
        .map((a) => `<li><a href="#a-${escapeHtml(a.id)}"><strong>${escapeHtml(a.refNo)}</strong> ${escapeHtml(a.title)}</a></li>`)
        .join("")}</ol>`,
    )
    .join("");

  const categories = book.categories
    .map(
      (c) => `<section class="category"><h2>${escapeHtml(c.name)}</h2>${c.abstracts.map(abstractHtml).join("")}</section>`,
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${title}</title>
<style>
  @page { size: A4; margin: 20mm; }
  body { font-family: Calibri, "Segoe UI", Roboto, Arial, sans-serif; color: #111; line-height: 1.45; margin: 0 auto; max-width: 800px; padding: 16px; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; background: #f3f4f6; padding: 12px; border-radius: 6px; margin-bottom: 24px; }
  .draft { background: #fee2e2; color: #991b1b; padding: 8px 12px; border-radius: 6px; font-weight: 600; margin-bottom: 16px; }
  .cover { text-align: center; padding: 80px 0; page-break-after: always; }
  .cover h1 { font-size: 2rem; margin: 0.5rem 0 1.5rem; }
  .toc { page-break-after: always; }
  .toc ol { padding-left: 1.2rem; }
  .toc a { color: inherit; text-decoration: none; }
  .category { page-break-before: always; }
  .abstract { page-break-inside: avoid; border-bottom: 1px solid #ddd; padding: 16px 0 24px; }
  .abstract + .abstract { page-break-before: always; }
  .meta { font-size: 0.8rem; font-weight: 600; color: #555; }
  .abstract h3 { margin: 4px 0 8px; font-size: 1.15rem; }
  .authors { margin-bottom: 4px; }
  .affiliations { font-size: 0.85rem; font-style: italic; color: #555; margin-bottom: 12px; }
  .body p { text-align: justify; margin: 0 0 8px; }
  .keywords { font-style: italic; font-size: 0.9rem; }
  @media print { .toolbar { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <div class="toolbar"><span><strong>${title}</strong> (${book.totalAbstracts} abstracts)</span><button type="button" onclick="window.print()">Print</button></div>
  ${book.isDraft ? `<div class="draft">DRAFT — includes accepted abstracts not yet confirmed by registration</div>` : ""}
  <div class="cover">
    <div><strong>${escapeHtml(book.organisation.name)}</strong></div>
    ${book.event.edition ? `<div>${escapeHtml(book.event.edition)}</div>` : ""}
    <h1>${escapeHtml(book.event.name)}</h1>
    <div><strong>Abstract Book</strong></div>
    ${where ? `<div>${where}</div>` : ""}
  </div>
  <nav class="toc"><h2>Contents</h2>${toc || "<p>No confirmed abstracts yet.</p>"}</nav>
  ${categories}
</body>
</html>`;
}
