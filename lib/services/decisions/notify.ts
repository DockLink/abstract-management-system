/**
 * Shared helpers for author-facing decision emails (DEC-05, DEC-08).
 */

/** Public base URL for links in emails: NEXT_PUBLIC_APP_URL, else the request origin. */
export function resolveAppBaseUrl(request?: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (request) {
    const url = new URL(request.url);
    return `${url.protocol}//${url.host}`;
  }
  return "";
}

export function eventLinks(appBaseUrl: string, orgSlug: string, eventSlug: string) {
  const base = `${appBaseUrl}/${orgSlug}/${eventSlug}`;
  return {
    dashboardUrl: `${base}/my-submissions`,
    registrationUrl: `${base}/register`,
    reviewsUrl: `${base}/reviews`,
  };
}

export interface RecipientSource {
  authors: Array<{ surname: string; initials: string; email: string; isPresenting?: boolean }>;
  submitter: { email: string; fullName: string | null };
}

/**
 * Decision emails go to the presenting author and, when different, to the
 * submitter (who owns the account and confirms the slot). Deduplicated by
 * email, case-insensitive. The greeting uses the presenting author's name.
 */
export function decisionRecipients(s: RecipientSource): { authorName: string; emails: string[] } {
  const presenter = s.authors.find((a) => a.isPresenting) ?? s.authors[0];
  const authorName = presenter
    ? `${presenter.initials} ${presenter.surname}`.trim()
    : s.submitter.fullName || s.submitter.email;

  const emails: string[] = [];
  const seen = new Set<string>();
  for (const e of [presenter?.email, s.submitter.email]) {
    const trimmed = e?.trim();
    if (!trimmed) continue;
    const k = trimmed.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    emails.push(trimmed);
  }
  return { authorName, emails };
}
