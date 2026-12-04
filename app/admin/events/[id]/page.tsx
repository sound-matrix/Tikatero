import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/service";
import { requireStaff } from "@/lib/admin/access";
import { EventMedia } from "@/components/discovery/media";
import { CategoryDetailsView } from "@/components/events/category-details-view";
import { allowsUnlisted, privateEventLabel } from "@/lib/events/category-details";
import { setEventUnlisted } from "@/lib/events/unlisted-action";
import { EventModeration } from "@/components/events/event-moderation";
import { LiveSalesFigures } from "@/components/console/live-sales";
import { loadEventSales } from "@/lib/payouts/read";
import { RefundPauseForm } from "@/components/refunds/pause-form";
import { RefundRulesFormFields } from "@/components/refunds/rules-editor";
import { loadRefundPause, readRefundRules } from "@/lib/refunds/read";
import { settingsFromRules } from "@/lib/refunds/rules";
import { saveAdminRefundRules } from "@/lib/refunds/actions";
import { Input } from "@/components/ui/input";
import { RefundDeskView } from "@/components/refunds/refund-desk";
import { loadRefundDesk } from "@/lib/refunds/desk";
import { loadAdminEventReview } from "@/lib/events/moderation-store";
import { statusLabel } from "@/lib/events/model";
import { statusLabels } from "@/lib/admin/model";
import { formatInr, formatIst } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EventSocialCard } from "@/components/admin/event-social-card";
import { reviewCompletion } from "./completion-action";

export const metadata: Metadata = { title: "Event review" };
type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    refund?: string;
    refund_error?: string;
    notice?: string;
    review_error?: string;
    visibility?: string;
    social?: string;
  }>;
};
const historyLabels: Record<string, string> = {
  event_unlisted_changed: "Event visibility changed",
  event_hidden: "Event hidden",
  event_unhidden: "Event shown again",
  event_removal_requested: "Removal requested",
  event_removal_withdrawn: "Request withdrawn",
  event_removal_rejected: "Request declined",
  event_removal_approved: "Removal approved",
  event_cancelled: "Event cancelled",
};

async function Review({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { client, account } = await requireStaff();
  const [review, desk, sales] = await Promise.all([
    loadAdminEventReview(id, client),
    loadRefundDesk(client, id),
    loadEventSales(client, id),
  ]);
  if (!review) notFound();
  const { event, host, tickets, request, history, hasOrders, grossPaise } = review;
  const admin = account.profile.role === "admin";
  const service = createServiceClient();
  const { data: completion } = await client
    .from("event_completions")
    .select("status,photo_paths,submitted_at,review_note")
    .eq("event_id", id)
    .maybeSingle();
  const [pause, rules, refundEvent] = await Promise.all([
    loadRefundPause(client, id),
    readRefundRules(service, id),
    service.from("events").select("refund_policy, refund_auto_approve").eq("id", id).single(),
  ]);
  if (refundEvent.error) throw new Error("Refund settings could not be loaded.");
  const [socialSettings, socialPosts] = admin
    ? await Promise.all([
        client
          .from("event_social_settings")
          .select("autopost,is_test,ig_collaborator")
          .eq("event_id", id)
          .maybeSingle(),
        client
          .from("social_posts")
          .select("id,platform,kind,status,permalink")
          .eq("event_id", id)
          .order("platform")
          .order("kind"),
      ])
    : [null, null];
  if (socialSettings?.error || socialPosts?.error)
    throw new Error("Social settings could not be loaded.");
  const own =
    account.organisers.some((org) => org.id === event.organiser_id) ||
    account.assignments?.some((item) => item.eventId === id && item.role === "manager");
  const sold = tickets.reduce((total, ticket) => total + ticket.qty_sold, 0);
  const queued =
    event.status === "cancelled" &&
    (desk?.orders.some((order) => order.status !== "refunded" && order.totalPaise > 0) ?? false);
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 md:px-8">
      <Button href="/admin/events">All events</Button>
      <div>
        <h1 className="text-3xl font-extrabold">{event.title}</h1>
        <p className="mt-2 text-sm font-semibold text-teal">
          {statusLabel(event.status, event.ends_at, event.starts_at)}
        </p>
      </div>
      {completion && (
        <Card className="space-y-3">
          <h2 className="text-xl font-bold">Event completion photos</h2>
          <p>
            Review status {completion.status}. {completion.review_note}
          </p>
          <div className="flex flex-wrap gap-3">
            {completion.photo_paths.map((_path, index) => (
              <a
                key={index}
                className="font-semibold text-teal underline"
                href={`/admin/events/${id}/completion-photo/${index}`}
                target="_blank"
                rel="noreferrer"
              >
                View photo {index + 1}
              </a>
            ))}
          </div>
          {completion.status === "pending" && (
            <form action={reviewCompletion} className="space-y-3">
              <input type="hidden" name="event" value={id} />
              <label className="block">
                Review note
                <textarea
                  name="reason"
                  maxLength={1000}
                  className="mt-1 block w-full rounded-lg border border-line p-2"
                />
              </label>
              <div className="flex gap-3">
                <button
                  type="submit"
                  name="decision"
                  value="approve"
                  className="rounded-lg bg-teal px-4 py-2 font-bold text-white"
                >
                  Confirm event happened
                </button>
                <button
                  type="submit"
                  name="decision"
                  value="reject"
                  className="rounded-lg border border-line px-4 py-2 font-bold"
                >
                  Reject photos
                </button>
              </div>
            </form>
          )}
        </Card>
      )}
      <div className="grid gap-5 md:grid-cols-2">
        <EventMedia title={event.title} posterKey={event.poster_key} theme={event.theme} />
        <Card className="space-y-3">
          <h2 className="text-xl font-extrabold">Event details</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-sm">
            <dt className="font-semibold">Organiser</dt>
            <dd>{host.display_name}</dd>
            <dt className="font-semibold">Host ID check</dt>
            <dd>{statusLabels[host.kyc_status] ?? host.kyc_status}</dd>
            <dt className="font-semibold">Starts</dt>
            <dd>{event.starts_at ? formatIst(event.starts_at) : "Date not set"}</dd>
            {event.ends_at && (
              <>
                <dt className="font-semibold">Ends</dt>
                <dd>{formatIst(event.ends_at)}</dd>
              </>
            )}
            {event.gates_open_at && (
              <>
                <dt className="font-semibold">Doors open</dt>
                <dd>{formatIst(event.gates_open_at)}</dd>
              </>
            )}
            <dt className="font-semibold">Venue</dt>
            <dd>
              {[event.venue_name, event.address, event.city, event.country]
                .filter(Boolean)
                .join(", ")}
            </dd>
            <dt className="font-semibold">Tickets sold</dt>
            <dd>{event.capacity ? `${sold} of ${event.capacity} seats` : sold}</dd>
            <dt className="font-semibold">Gross sales</dt>
            <dd>{formatInr(grossPaise)} incl. GST</dd>
          </dl>
          <h3 className="pt-2 font-bold">Ticket types</h3>
          {tickets.length ? (
            <ul className="space-y-2 text-sm">
              {tickets.map((ticket) => (
                <li
                  key={ticket.id}
                  className="flex flex-wrap justify-between gap-2 border-t border-line pt-2"
                >
                  <span className="font-semibold">{ticket.name}</span>
                  <span>
                    {ticket.qty_sold} of {ticket.qty_total} sold ·{" "}
                    {ticket.price_paise
                      ? `${formatInr(ticket.price_paise)} incl. GST`
                      : "Free entry"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No ticket types yet.</p>
          )}
        </Card>
      </div>
      <section id="event-visibility">
        <Card className="space-y-3">
          <h2 className="text-xl font-extrabold">About this event</h2>
          {event.category && <p className="font-semibold">{event.category}</p>}
          <CategoryDetailsView category={event.category} details={event.details} showAge />
          <p>
            <strong>Unlisted:</strong> {event.is_unlisted ? "Yes" : "No"}
          </p>
          {query.visibility === "saved" && <p role="status">Event visibility saved.</p>}
          {query.visibility === "stale" && (
            <p role="alert">This event changed. Review its current visibility and try again.</p>
          )}
          {query.visibility === "error" && (
            <p role="alert">Event visibility could not be saved. Check the reason and try again.</p>
          )}
          {admin && allowsUnlisted(event.category ?? "") && (
            <form action={setEventUnlisted} className="space-y-4 border-t border-line pt-4">
              <input type="hidden" name="event_id" value={id} />
              <input type="hidden" name="revision" value={event.wizard_revision} />
              <label className="flex min-h-12 items-center gap-3 font-semibold">
                <input
                  type="checkbox"
                  name="is_unlisted"
                  value="yes"
                  defaultChecked={event.is_unlisted}
                  className="size-5 shrink-0 accent-teal"
                />
                {privateEventLabel}
              </label>
              <Input
                label="Reason for changing visibility"
                name="reason"
                required
                maxLength={300}
              />
              <Button type="submit" variant="primary">
                Save visibility
              </Button>
            </form>
          )}
        </Card>
      </section>
      {sales && (
        <>
          <LiveSalesFigures initial={sales} staff />
          <Button href={`/admin/events/${id}/export.xlsx`} prefetch={false}>
            Download Excel
          </Button>
        </>
      )}
      {admin && (
        <EventSocialCard
          eventId={id}
          autopost={socialSettings?.data?.autopost ?? true}
          isTest={socialSettings?.data?.is_test ?? null}
          collaborator={socialSettings?.data?.ig_collaborator ?? null}
          posts={socialPosts?.data ?? []}
          notice={query.social}
          error={query.social}
        />
      )}
      <section id="refund-settings">
        <Card className="space-y-4">
          <h2 className="text-xl font-extrabold">Refund settings</h2>
          {(pause.event_paused || pause.site_paused) && (
            <p className="rounded-xl bg-danger-soft p-4 font-semibold text-danger">
              Refunds paused: {pause.waiting} waiting, {formatInr(pause.waiting_paise)} total.
            </p>
          )}
          {(query.refund === "rules" || query.refund === "pause") && (
            <p role="status">Refund settings saved.</p>
          )}
          {query.refund_error && (
            <p role="alert" className="text-danger">
              {query.refund_error}
            </p>
          )}
          {admin && (
            <>
              <RefundPauseForm eventId={id} paused={pause.event_paused} />
              <form action={saveAdminRefundRules} className="space-y-4 border-t border-line pt-4">
                <input type="hidden" name="event_id" value={id} />
                <RefundRulesFormFields
                  initial={settingsFromRules(
                    refundEvent.data.refund_policy,
                    rules,
                    refundEvent.data.refund_auto_approve,
                  )}
                />
                <Input
                  label="Reason for changing the rules"
                  name="reason"
                  required
                  maxLength={300}
                />
                <Button type="submit" variant="primary">
                  Save refund rules
                </Button>
              </form>
            </>
          )}
        </Card>
      </section>
      <EventModeration
        event={event}
        request={request}
        staff
        admin={admin}
        own={own}
        hasOrders={hasOrders}
        queued={queued}
        notice={query.notice}
        error={query.review_error}
      />
      <Card className="space-y-3">
        <h2 className="text-xl font-extrabold">Event history</h2>
        {history.length ? (
          <ul className="divide-y divide-line">
            {history.map((entry) => (
              <li key={entry.id} className="py-2">
                <p className="font-semibold">
                  {historyLabels[entry.action] ?? entry.action.replaceAll("_", " ")} ·{" "}
                  {formatIst(entry.created_at)}
                </p>
                {entry.reason && <p className="text-sm text-muted">{entry.reason}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No review activity yet.</p>
        )}
      </Card>
      {desk && (
        <RefundDeskView
          desk={desk}
          asStaff
          notice={query.refund === "updated" ? "The refund has been updated." : undefined}
          error={query.refund_error}
        />
      )}
    </main>
  );
}

export default function Page(props: Props) {
  return (
    <Suspense fallback={<p className="p-8">Loading event…</p>}>
      <Review {...props} />
    </Suspense>
  );
}
