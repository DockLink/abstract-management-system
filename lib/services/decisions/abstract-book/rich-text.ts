/**
 * Converts the abstract body HTML produced by the TipTap editor (SUB-04:
 * bold, italic, superscript, subscript, Greek / medical symbols; no tables
 * or images) into paragraphs of formatted runs, so the Word, PDF and HTML
 * abstract books keep the formatting instead of flattening it.
 */

export interface TextRunSpec {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  sup?: boolean;
  sub?: boolean;
}

export type Paragraph = TextRunSpec[];

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  plusmn: "±",
  deg: "°",
  micro: "µ",
  times: "×",
  divide: "÷",
  le: "≤",
  ge: "≥",
  ne: "≠",
  asymp: "≈",
  middot: "·",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ε",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  pi: "π",
  sigma: "σ",
  tau: "τ",
  chi: "χ",
  omega: "ω",
  Delta: "Δ",
  Sigma: "Σ",
  Omega: "Ω",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

type Style = Omit<TextRunSpec, "text">;

const STYLE_TAGS: Record<string, keyof Style> = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  u: "underline",
  sup: "sup",
  sub: "sub",
};

const BLOCK_TAGS = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol"]);

/** Parses limited inline HTML into paragraphs of runs. Unknown tags are dropped, their text kept. */
export function htmlToParagraphs(html: string | null | undefined): Paragraph[] {
  if (!html) return [];

  const paragraphs: Paragraph[] = [];
  let current: Paragraph = [];
  const stack: Array<keyof Style | null> = [];

  const style = (): Style => {
    const s: Style = {};
    for (const k of stack) if (k) s[k] = true;
    if (s.sup && s.sub) delete s.sub;
    return s;
  };

  const pushText = (raw: string) => {
    const text = decodeEntities(raw.replace(/\s+/g, " "));
    if (!text) return;
    const s = style();
    const last = current[current.length - 1];
    if (
      last &&
      !!last.bold === !!s.bold &&
      !!last.italic === !!s.italic &&
      !!last.underline === !!s.underline &&
      !!last.sup === !!s.sup &&
      !!last.sub === !!s.sub
    ) {
      last.text += text;
    } else {
      current.push({ text, ...s });
    }
  };

  const endParagraph = () => {
    // Trim leading/trailing whitespace of the paragraph.
    if (current.length > 0) {
      current[0].text = current[0].text.replace(/^\s+/, "");
      const last = current[current.length - 1];
      last.text = last.text.replace(/\s+$/, "");
      current = current.filter((r) => r.text.length > 0);
    }
    if (current.length > 0) paragraphs.push(current);
    current = [];
  };

  const tokenRe = /<\s*(\/)?\s*([a-z0-9]+)[^>]*?(\/)?\s*>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const [, closing, rawTag, selfClosing, text] = m;
    if (text !== undefined) {
      pushText(text);
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (tag === "br") {
      endParagraph();
      continue;
    }
    if (tag === "script" || tag === "style") continue;
    if (BLOCK_TAGS.has(tag)) {
      endParagraph();
      if (!closing && tag === "li") current.push({ text: "• " });
      continue;
    }
    const styleKey = STYLE_TAGS[tag] ?? null;
    if (closing) {
      const idx = stack.lastIndexOf(styleKey);
      if (idx >= 0) stack.splice(idx, 1);
    } else if (!selfClosing) {
      stack.push(styleKey);
    }
  }
  endParagraph();
  return paragraphs;
}

/** Plain text of a paragraph list (for search, tests and fallbacks). */
export function paragraphsToText(paragraphs: Paragraph[]): string {
  return paragraphs.map((p) => p.map((r) => r.text).join("")).join("\n");
}
