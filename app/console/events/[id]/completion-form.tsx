"use client";
import { useActionState } from "react";
import { submitCompletion } from "./completion-action";
import { Button } from "@/components/ui/button";

export function CompletionForm({ eventId }: { eventId: string }) {
  const [state, action, pending] = useActionState(submitCompletion, {});
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="event" value={eventId} />
      <label className="block font-semibold">
        Live event photos
        <input
          className="mt-2 block w-full"
          type="file"
          name="photos"
          accept="image/jpeg,image/png,image/webp"
          multiple
          required
        />
      </label>
      <p className="text-sm text-muted">
        After the event ends, upload one to five photos from it (up to 750 KB each). Staff will
        review them before releasing payment.
      </p>
      <Button type="submit" disabled={pending}>
        {pending ? "Submitting…" : "End event and submit photos"}
      </Button>
      {state.error && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
      {state.success && (
        <p role="status" className="text-teal">
          {state.success}
        </p>
      )}
    </form>
  );
}
