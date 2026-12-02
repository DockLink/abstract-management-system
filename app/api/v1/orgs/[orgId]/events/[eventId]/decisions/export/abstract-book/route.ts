import { routeParams } from "@/lib/api/params";
import { badRequest, serverError } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/supabase";
import { requireEventAdmin } from "@/lib/auth/rbac";
import {
  loadAbstractBook,
  renderAbstractBookDocx,
  renderAbstractBookHtml,
  renderAbstractBookPdf,
} from "@/lib/services/decisions/abstract-book";
import { writeAuditLog } from "@/lib/services/events/audit";
import { exportQuerySchema } from "@/lib/validators/decisions";

type Ctx = { params: Promise<{ orgId: string; eventId: string }> };

/**
 * DEC-10: abstract book export. Confirmed abstracts only; includeAccepted=true
 * adds accepted (unregistered) abstracts as a DRAFT proof. Event admins only:
 * the book spans every category.
 */
export async function GET(request: Request, context: Ctx) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const { orgId, eventId } = await routeParams(context);
    const admin = await requireEventAdmin(auth.ctx, orgId, eventId);
    if (!admin.ok) return admin.response;

    const url = new URL(request.url);
    const parsed = exportQuerySchema.safeParse({ format: url.searchParams.get("format") ?? undefined });
    if (!parsed.success) return badRequest("Supported formats are docx, pdf and html");
    const format = parsed.data.format;
    const includeAccepted = url.searchParams.get("includeAccepted") === "true";

    const book = await loadAbstractBook(orgId, eventId, { includeAccepted });
    const filename = `${book.event.slug}-abstract-book${book.isDraft ? "-draft" : ""}`;

    await writeAuditLog({
      orgId,
      eventId,
      actorId: auth.ctx.user.id,
      action: "export.abstract_book",
      entity: "Event",
      entityId: eventId,
      after: { format, includeAccepted, abstracts: book.totalAbstracts },
    });

    const noStore = { "Cache-Control": "private, no-store" };

    if (format === "html") {
      return new Response(renderAbstractBookHtml(book), {
        headers: {
          ...noStore,
          "Content-Type": "text/html; charset=utf-8",
          // The preview is static: no scripts other than the inline print button.
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
        },
      });
    }

    if (format === "pdf") {
      const pdf = await renderAbstractBookPdf(book);
      return new Response(new Uint8Array(pdf), {
        headers: {
          ...noStore,
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}.pdf"`,
        },
      });
    }

    const docx = await renderAbstractBookDocx(book);
    return new Response(new Uint8Array(docx), {
      headers: {
        ...noStore,
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${filename}.docx"`,
      },
    });
  } catch (error) {
    console.error("GET /decisions/export/abstract-book error", error);
    return serverError();
  }
}
