import { withSignedPhotos } from "@/lib/photo-sign";
import { refuseSuspended } from "@/lib/access-guard";
import { rejectCrossOrigin } from "@/lib/request-guard";
import { eligibilityError } from "@/lib/onboarding-data";
import {
  completeOnboarding,
  draftFromDb,
  ensureProfileRow,
} from "@/lib/onboarding-store";
import { createSupabaseClientForApi } from "@/lib/supabase/api-auth";

async function postHandler(request: Request) {
  const blocked=rejectCrossOrigin(request);if(blocked)return blocked;
  const supabase = await createSupabaseClientForApi(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email) {
    return Response.json({ error: "Sign in to continue onboarding." }, { status: 401 });
  }
  const restricted = await refuseSuspended(request, user.id);
  if (restricted) return restricted;

  await ensureProfileRow(user.id, user.email, supabase);
  const draft = await draftFromDb(user.id, supabase);
  const problem = eligibilityError(draft);
  if (problem) {
    return Response.json({ error: problem }, { status: 400 });
  }

  await completeOnboarding(user.id, supabase);
  return Response.json({ ok: true });
}

export const POST = withSignedPhotos(postHandler);
