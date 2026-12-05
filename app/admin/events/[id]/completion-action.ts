"use server";
import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/admin/access";

export async function reviewCompletion(form: FormData) {
  const { client } = await requireStaff();
  const eventId = String(form.get("event") ?? "");
  const decision = String(form.get("decision") ?? "");
  const reason = String(form.get("reason") ?? "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(eventId) || !["approve", "reject"].includes(decision)) return;
  const { error } = await client.rpc("review_event_completion", {
    p_event: eventId,
    p_approved: decision === "approve",
    p_note: reason,
  });
  if (error)
    throw new Error("The event review could not be saved. Check the reason and try again.");
  revalidatePath(`/admin/events/${eventId}`);
  revalidatePath(`/console/events/${eventId}`);
  revalidatePath("/admin/payouts");
}
