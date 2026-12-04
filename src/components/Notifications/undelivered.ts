import type { OnboardingRequest } from "@/data/onboarding/types";

/** The latest resubmission's undelivered reason, or null. */
export function undeliveredReason(request: Pick<OnboardingRequest, "decisions">) {
  const last = request.decisions.at(-1);
  const delivery = last?.kind === "resubmit" ? last.resubmission?.reviewerNotification : undefined;
  return delivery?.status === "undelivered" ? delivery.reason : null;
}
