import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/admin/access";
import { createServiceClient } from "@/lib/supabase/service";
import { PRIVATE_BUCKET } from "@/lib/storage";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; index: string }> },
) {
  const { id, index } = await params;
  const { account } = await requireStaff();
  if (account.profile.role !== "admin" && account.profile.role !== "staff")
    return new Response(null, { status: 403 });
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-4]$/.test(index))
    return new Response(null, { status: 404 });
  const service = createServiceClient();
  const { data } = await service
    .from("event_completions")
    .select("photo_paths")
    .eq("event_id", id)
    .maybeSingle();
  const path = data?.photo_paths[Number(index)];
  if (!path) return new Response(null, { status: 404 });
  const { data: signed, error } = await service.storage
    .from(PRIVATE_BUCKET)
    .createSignedUrl(path, 60);
  if (error || !signed) return new Response(null, { status: 503 });
  return NextResponse.redirect(signed.signedUrl, {
    headers: { "cache-control": "private, no-store" },
  });
}
