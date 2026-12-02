import Link from "next/link";
import { Ticket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";

/**
 * Target of "Register now" (SUB-16, TKT-11) and {registration_url} in
 * decision emails. Placeholder until Module 5 (Ticketing) ships; then this
 * page becomes the registration form and payment.
 */
export default async function RegisterPage({
  params,
}: {
  params: Promise<{ orgSlug: string; eventSlug: string }>;
}) {
  const { orgSlug, eventSlug } = await params;
  const portal = `/${orgSlug}/${eventSlug}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Registration"
        description="Register and pay to confirm your place, and your presentation slot if your abstract was accepted."
      />
      <EmptyState
        icon={Ticket}
        title="Registration opens soon"
        description="Online registration for this event isn't open yet. Your accepted abstract is confirmed for the programme and abstract book once the presenting author's registration is paid. We'll email you when registration opens."
        action={
          <Button asChild variant="outline">
            <Link href={`${portal}/my-submissions`}>Back to my submissions</Link>
          </Button>
        }
      />
    </div>
  );
}
