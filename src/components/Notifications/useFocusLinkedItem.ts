// A notification's link (#101) opens a screen at one request: once that
// screen's list has the request, move focus to it and scroll it into view.
import React from "react";

/** The DOM id a linkable request card carries. */
export function linkedItemId(requestId: string): string {
  return `request-${requestId}`;
}

export function useFocusLinkedItem(requestId: string | undefined, ready: boolean): void {
  const done = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (!requestId || !ready || done.current === requestId) return;
    const element = document.getElementById(linkedItemId(requestId));
    if (!element) return;
    done.current = requestId;
    element.focus();
    element.scrollIntoView?.({ block: "start" });
  }, [requestId, ready]);
}
