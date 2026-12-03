// When a resubmission's reviewer notifications weren't written (#101): the
// membership snapshot couldn't confirm the EDP admin group's members, so
// nobody was told in-app. Shown on the request, to the provider and the
// reviewers, so a missed notification is never silent.
import { UNDELIVERED_REASON_TEXT } from "@/data/notifications/recipients";
import type { OnboardingRequest } from "@/data/onboarding/types";

import { Notice } from "../Onboarding/shared";
import { undeliveredReason } from "./undelivered";

export function UndeliveredReviewerNotice({
  request,
  audience,
}: {
  request: Pick<OnboardingRequest, "decisions">;
  audience: "provider" | "reviewer";
}) {
  const reason = undeliveredReason(request);
  if (!reason) return null;
  return (
    <Notice tone="warning">
      {audience === "provider" ? (
        <>
          <strong>Your answer is in the reviewers&apos; inbox.</strong> They weren&apos;t sent an
          in-app notification because {UNDELIVERED_REASON_TEXT[reason]}.
        </>
      ) : (
        <>
          <strong>No in-app notification went out for this answer</strong> because{" "}
          {UNDELIVERED_REASON_TEXT[reason]}.
        </>
      )}
    </Notice>
  );
}
