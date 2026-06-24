import type {
  TrackingRunFailureCategory,
  TrackingRunFailureUserAction,
} from '@open-design/contracts';

import type { ChatMessage } from '../types';

export interface ErrorStatusClassification {
  failure_category?: TrackingRunFailureCategory;
  user_action?: TrackingRunFailureUserAction;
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
