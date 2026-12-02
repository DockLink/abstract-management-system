"use client";

import { createClient } from "@/lib/supabase/client";
import {
  rawApiFetch,
  type ApiResult,
  type FetchOptions,
} from "@/lib/api/http";

export type { ApiResult, FetchOptions };

async function browserToken(explicit?: string | null): Promise<string | null> {
  if (explicit !== undefined) return explicit;
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Browser-safe API fetch (uses Supabase browser session). */
export async function apiFetch<T>(
  path: string,
  options: FetchOptions = {},
): Promise<ApiResult<T>> {
  const token = await browserToken(options.token);
  return rawApiFetch<T>(path, token, options);
}

/**
 * Downloads a file from an authenticated API route. Plain <a href> links
 * can't carry the bearer token the API requires, so fetch the file with the
 * session token and hand it to the browser as a download (or open it in a
 * new tab for HTML previews).
 */
export async function apiDownload(
  path: string,
  options: { filename?: string; openInNewTab?: boolean } = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  // Open the tab synchronously (inside the click) so pop-up blockers allow it.
  const tab = options.openInNewTab ? window.open("", "_blank") : null;
  const token = await browserToken();
  const res = await fetch(path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    tab?.close();
    let message = `Download failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      // not JSON
    }
    return { ok: false, message };
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  if (tab) {
    tab.location.href = url;
  } else {
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const a = document.createElement("a");
    a.href = url;
    a.download = options.filename ?? match?.[1] ?? "download";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { ok: true };
}
