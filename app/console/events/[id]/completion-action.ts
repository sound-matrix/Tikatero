"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireAccount } from "@/lib/auth/account";
import { createServiceClient } from "@/lib/supabase/service";
import { PRIVATE_BUCKET } from "@/lib/storage";

type State = { error?: string; success?: string };
const extensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function submitCompletion(_state: State, form: FormData): Promise<State> {
  const { client, account } = await requireAccount();
  const eventId = String(form.get("event") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return { error: "Choose an event." };
  const { data: event } = await client
    .from("events")
    .select("organiser_id")
    .eq("id", eventId)
    .maybeSingle();
  const { data: owner } = event
    ? await client.from("organisers").select("owner_id").eq("id", event.organiser_id).maybeSingle()
    : { data: null };
  if (!owner || owner.owner_id !== account.profile.id)
    return { error: "Only the organiser can close this event." };
  const files = form.getAll("photos");
  if (
    files.length < 1 ||
    files.length > 5 ||
    files.some(
      (file) =>
        !(file instanceof File) || !extensions[file.type] || file.size < 1 || file.size > 750_000,
    )
  )
    return { error: "Choose one to five JPEG, PNG or WebP photos, up to 750 KB each." };
  const service = createServiceClient();
  const paths: string[] = [];
  let submitted = false;
  try {
    for (const file of files as File[]) {
      const bytes = Buffer.from(await file.arrayBuffer());
      const valid =
        file.type === "image/png"
          ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : file.type === "image/jpeg"
            ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
            : bytes.subarray(0, 4).toString() === "RIFF" &&
              bytes.subarray(8, 12).toString() === "WEBP";
      if (!valid) return { error: "A photo does not match its file type." };
      const path = `event-completions/${eventId}/${randomUUID()}.${extensions[file.type]}`;
      const { error } = await service.storage
        .from(PRIVATE_BUCKET)
        .upload(path, bytes, { contentType: file.type, upsert: false });
      if (error) throw error;
      paths.push(path);
    }
    const { error } = await client.rpc("submit_event_completion", {
      p_event: eventId,
      p_paths: paths,
    });
    if (error)
      return {
        error:
          "The event could not be submitted. Check that it has ended and has not already been submitted.",
      };
    submitted = true;
    revalidatePath(`/console/events/${eventId}`);
    revalidatePath(`/admin/events/${eventId}`);
    return { success: "Event photos submitted for review." };
  } catch {
    return { error: "The photos could not be saved. Please try again." };
  } finally {
    if (!submitted && paths.length) {
      const { data } = await service
        .from("event_completions")
        .select("photo_paths")
        .eq("event_id", eventId)
        .maybeSingle();
      const unused = paths.filter((path) => !data?.photo_paths.includes(path));
      if (unused.length) await service.storage.from(PRIVATE_BUCKET).remove(unused);
    }
  }
}
