import type {
  TrackingRunFailureCategory,
  TrackingRunFailureUserAction,
} from '@open-design/contracts';

import type { ChatMessage } from '../types';

export interface ErrorStatusClassification {
  failure_category?: TrackingRunFailureCategory;
  user_action?: TrackingRunFailureUserAction;
}

// The daemon stamps its canonical failure classification (#3408 §5) onto the
// SSE error; `daemonSseError()` forwards it onto the thrown Error as
// `failureCategory` / `userAction` (plain strings). Pull those back into the
// snake_case event shape the error card reads, so every error path persists the
// daemon-decided `user_action` instead of letting the card fall back to a bare
// Retry. Returns undefined when the Error carries no classification (older
// daemons / non-daemon errors), which keeps `appendErrorStatusEvent` on its
// raw-code fallback.
export function errorStatusClassificationFromError(
  err: unknown,
): ErrorStatusClassification | undefined {
  const e = err as { failureCategory?: string; userAction?: string } | null;
  if (!e || (!e.failureCategory && !e.userAction)) return undefined;
  return {
    ...(e.failureCategory
      ? { failure_category: e.failureCategory as ErrorStatusClassification['failure_category'] }
      : {}),
    ...(e.userAction
      ? { user_action: e.userAction as ErrorStatusClassification['user_action'] }
      : {}),
  };
}

export function appendErrorStatusEvent(
  message: ChatMessage,
  detail: string,
  code?: string,
  classification?: ErrorStatusClassification,
): ChatMessage {
  if (!detail) return message;
  const events = message.events ?? [];
  const last = events[events.length - 1];
  if (last?.kind === 'status' && last.label === 'error' && last.detail === detail) {
    return message;
  }
  if (!detail?.trim()) {
    return message;
  }
  return {
    ...message,
    events: [
      ...events,
      {
        kind: 'status',
        label: 'error',
        detail,
        ...(code ? { code } : {}),
        ...(classification?.failure_category
          ? { failure_category: classification.failure_category }
          : {}),
        ...(classification?.user_action
          ? { user_action: classification.user_action }
          : {}),
      },
    ],
  };
}
