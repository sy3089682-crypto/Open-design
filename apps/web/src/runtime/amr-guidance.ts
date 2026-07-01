// Shared logic that maps a failed run's error code + agent into the failure
// UI: which contextual button the gray error card shows, whether to override
// the error text, and whether to show the AMR promotion card below. Kept in
// its own module so ChatPane / ProjectView / AssistantMessage can import it
// without a circular dependency.

import type {
  TrackingRunFailureCategory,
  TrackingRunFailureUserAction,
} from '@open-design/contracts';

// AMR model-gateway console wallet (account, balance, recharge).
// `source=open_design` tags the landing page_view so vela analytics can
// attribute the visit to Open Design (per-product revenue/traffic attribution).
export const AMR_CONSOLE_URL =
  'https://open-design.ai/amr/wallet?source=open_design';
export const AMR_RECHARGE_URL = AMR_CONSOLE_URL;

const AMR_CONSOLE_URL_BY_PROFILE: Record<string, string> = {
  prod: AMR_CONSOLE_URL,
  test: 'https://vela.powerformer.net/wallet?source=open_design',
  local: 'http://localhost:5173/wallet?source=open_design',
};

export function amrConsoleUrlForProfile(profile: string | null | undefined): string {
  const normalized = profile?.trim() || 'prod';
  return AMR_CONSOLE_URL_BY_PROFILE[normalized] ?? AMR_CONSOLE_URL;
}

export function amrRechargeUrlForProfile(profile: string | null | undefined): string {
  return amrConsoleUrlForProfile(profile);
}

// Console wallet deep-linked to open the subscription/plans modal
// (`view=plans`), used by the "Upgrade" affordances next to the plan tier.
export function amrPlansUrlForProfile(profile: string | null | undefined): string {
  const base = amrConsoleUrlForProfile(profile);
  return base.includes('?') ? `${base}&view=plans` : `${base}?view=plans`;
}

export function amrProfileBadgeLabel(profile: string | null | undefined): string | null {
  if (profile === 'test') return 'TEST';
  if (profile === 'local') return 'LOCAL';
  return null;
}

// Codes that mean a non-AMR agent hit "the model service rejected or could not
// serve the run" — auth missing/invalid, quota/rate exhausted, or the upstream
// model endpoint was unavailable. These are the failures worth promoting AMR
// for. Generic process failures (AGENT_EXECUTION_FAILED) and missing binaries
// (AGENT_UNAVAILABLE) are excluded.
const PROMOTE_AMR_CODES = new Set<string>([
  'AGENT_AUTH_REQUIRED',
  'UNAUTHORIZED',
  'RATE_LIMITED',
  'UPSTREAM_UNAVAILABLE',
]);

// Primary action offered in the gray error card.
//   - retry:                       re-run with the current agent.
//   - authorize:                   AMR sign-in/authorize flow, then auto-retry on success.
//   - recharge:                    open the AMR wallet (manual retry afterwards).
//   - launch-terminal-auth:        Antigravity-specific. agy's `-p`
//                                  print mode cannot complete Google
//                                  Sign-In on its own (no input field
//                                  for the auth code), so OD spawns a
//                                  system Terminal running `agy` and
//                                  the user finishes OAuth there.
//   - launch-terminal-switch-model: Antigravity-specific. agy has no
//                                  `--model` flag (upstream #35), so
//                                  switching to a model with available
//                                  quota means opening agy's TUI and
//                                  using its Switch Model picker. The
//                                  daemon spawns the same terminal as
//                                  launch-terminal-auth — the button
//                                  label is the only thing that changes.
// Both terminal-launch actions pair with `secondaryRetry: true` so the
// user has a Retry button after the external step completes (OAuth /
// switching models happens out-of-band; we can't auto-retry from the
// daemon side).
//   - switch-model:                non-AMR model_unavailable / quota — open the
//                                  model picker and pick another model. Pairs
//                                  with the AMR promotion card (switching to AMR
//                                  is the steadiest "other model").
//   - reduce-context:              prompt_too_large / context overflow — the
//                                  context sent is too big; trim selected
//                                  context (or switch to a stdin-capable
//                                  adapter) before retrying.
export type RunFailurePrimaryAction =
  | 'retry'
  | 'authorize'
  | 'recharge'
  | 'switch-model'
  | 'reduce-context'
  | 'launch-terminal-auth'
  | 'launch-terminal-switch-model';

// i18n keys for the gray-card text override (null = show the raw error).
// Keys ending in a value with `{agent}` are interpolated at render time via
// t(key, { agent }) (see ChatPane displayError).
export type RunFailureMessageKey =
  | 'chat.amrError.authMessage'
  | 'chat.amrError.balanceMessage'
  | 'chat.connectionDropped'
  | 'chat.runError.signInMessage.amr'
  | 'chat.runError.signInMessage.other'
  | null;

// i18n keys for the unified error card's TITLE (the "error type" line above the
// detail message). Frontend-only mapping from error code → human-readable type;
// the daemon does not yet emit a type name (the raw status label is just the
// word "error"). A full backend type ⇄ frontend pairing is a later effort.
export type RunFailureTitleKey =
  | 'chat.runError.title.authRequired'
  | 'chat.runError.title.balance'
  | 'chat.runError.title.connectionDropped'
  | 'chat.runError.title.signInRequired'
  | 'chat.runError.title.rateLimited'
  | 'chat.runError.title.modelUnavailable'
  | 'chat.runError.title.promptTooLarge'
  | 'chat.runError.title.generic';

export interface RunFailureUi {
  primaryAction: RunFailurePrimaryAction;
  // Title shown above the detail message — names the failure type.
  titleKey: RunFailureTitleKey;
  // Override the gray error card's text (e.g. AMR auth / balance get a clearer
  // explanation than the raw upstream string).
  messageKey: RunFailureMessageKey;
  // Show a secondary plain "retry" button alongside the primary action (used
  // by the recharge case, where retry is manual after topping up).
  secondaryRetry: boolean;
  // Show the AMR promotion card under the gray error card.
  showSwitchCard: boolean;
}

// The daemon's canonical failure classification (#3408 §5). The web prefers the
// daemon-decided `userAction` over re-deriving a CTA from the raw error code or
// from `failureCategory`: the classifier already made the decision at the run
// terminal choke point, and re-deriving it on the web risks the two layers
// drifting when the classifier gains new values. `failureCategory` is carried
// for display/telemetry only — it does NOT pick the CTA.
export interface RunFailureClassificationSignal {
  failureCategory?: TrackingRunFailureCategory | null;
  userAction?: TrackingRunFailureUserAction | null;
}

// Resolve the failure UI for a failed run.
//
// When the daemon supplied a structured `userAction` (and it isn't the
// unresolved `none`), the CTA is driven directly off it — see
// `uiFromUserAction`. Otherwise — older daemons that predate the field, or a
// partially-classified run that landed a category but no actionable
// `userAction` — we fall through to the raw `error_code` map below, so the card
// never regresses to a blank CTA.
//
// error_code map (the fallback):
//   - AMR agent, auth required      → authorize-and-retry button, clearer copy
//   - AMR agent, insufficient funds → recharge button + manual retry, clearer copy
//   - AMR agent, anything else      → plain retry
//   - non-AMR agent, model/auth/quota error → plain retry + promotion card
//   - non-AMR agent, generic failure        → plain retry
export function resolveRunFailureUi(
  code: string | null | undefined,
  agentId: string | null | undefined,
  classification?: RunFailureClassificationSignal | null,
): RunFailureUi {
  const userAction = classification?.userAction;
  if (userAction && userAction !== 'none') {
    return uiFromUserAction(userAction, agentId, code);
  }
  return uiFromErrorCode(code, agentId);
}

// CTA driven by the daemon-decided `user_action`. Agent-aware where the same
// action has an agent-specific shape (AMR sign-in pill vs Antigravity's
// terminal-only OAuth/model-switch). Stays within the existing primary-action
// vocabulary plus the new `switch-model` / `reduce-context` entries.
function uiFromUserAction(
  userAction: Exclude<TrackingRunFailureUserAction, 'none'>,
  agentId: string | null | undefined,
  code: string | null | undefined,
): RunFailureUi {
  // Antigravity quota failures keep their code-specific override ahead of the
  // user_action routing. agy has no `--model` flag (upstream #35), so the only
  // recovery for a rate-limited model is opening its terminal model switcher.
  // The daemon classifies retryable rate limits as `user_action: 'retry'`,
  // which would otherwise fall through to the generic retry card below and lose
  // this agent's escape hatch — mirror uiFromErrorCode's Antigravity RATE_LIMITED
  // branch here so a classified run still gets launch-terminal-switch-model.
  if (agentId === 'antigravity' && code === 'RATE_LIMITED') {
    return {
      primaryAction: 'launch-terminal-switch-model',
      titleKey: 'chat.runError.title.rateLimited',
      messageKey: null,
      secondaryRetry: true,
      showSwitchCard: false,
    };
  }
  switch (userAction) {
    case 'login': {
      if (agentId === 'amr') {
        return {
          primaryAction: 'authorize',
          titleKey: 'chat.runError.title.signInRequired',
          messageKey: 'chat.runError.signInMessage.amr',
          secondaryRetry: false,
          showSwitchCard: false,
        };
      }
      if (agentId === 'antigravity') {
        return {
          primaryAction: 'launch-terminal-auth',
          titleKey: 'chat.runError.title.signInRequired',
          messageKey: null,
          secondaryRetry: true,
          showSwitchCard: false,
        };
      }
      // Non-AMR, non-antigravity: their login lives in the user's own terminal,
      // so offer Retry (re-run after they log in locally) + promote AMR.
      return {
        primaryAction: 'retry',
        titleKey: 'chat.runError.title.signInRequired',
        messageKey: 'chat.runError.signInMessage.other',
        secondaryRetry: false,
        showSwitchCard: true,
      };
    }
    case 'recharge':
      return {
        primaryAction: 'recharge',
        titleKey: 'chat.runError.title.balance',
        messageKey: 'chat.amrError.balanceMessage',
        secondaryRetry: true,
        showSwitchCard: false,
      };
    case 'switch_model': {
      // Antigravity has no `--model` flag (upstream #35): switching means
      // opening agy's TUI, same terminal-launch handler as auth.
      if (agentId === 'antigravity') {
        return {
          primaryAction: 'launch-terminal-switch-model',
          titleKey: 'chat.runError.title.rateLimited',
          messageKey: null,
          secondaryRetry: true,
          showSwitchCard: false,
        };
      }
      return {
        primaryAction: 'switch-model',
        titleKey: 'chat.runError.title.modelUnavailable',
        messageKey: null,
        secondaryRetry: true,
        // AMR is the steadiest "other model" — promote it alongside.
        showSwitchCard: agentId !== 'amr',
      };
    }
    case 'reduce_context':
      return {
        primaryAction: 'reduce-context',
        titleKey: 'chat.runError.title.promptTooLarge',
        messageKey: null,
        secondaryRetry: true,
        showSwitchCard: false,
      };
    case 'install_cli':
    case 'fix_config':
      // No dedicated button for these in the card vocabulary; the raw daemon
      // guidance text explains the fix and Retry re-runs once it's resolved.
      return {
        primaryAction: 'retry',
        titleKey: 'chat.runError.title.generic',
        messageKey: null,
        secondaryRetry: false,
        showSwitchCard: false,
      };
    case 'retry':
    default: {
      // A mid-response connection drop keeps its localized copy even when the
      // daemon classifies the action as a plain retry.
      if (code === 'AGENT_CONNECTION_DROPPED') {
        return {
          primaryAction: 'retry',
          titleKey: 'chat.runError.title.connectionDropped',
          messageKey: 'chat.connectionDropped',
          secondaryRetry: false,
          showSwitchCard: false,
        };
      }
      const promote = typeof code === 'string' && PROMOTE_AMR_CODES.has(code);
      return {
        primaryAction: 'retry',
        titleKey: 'chat.runError.title.generic',
        messageKey: null,
        secondaryRetry: false,
        showSwitchCard: agentId !== 'amr' && promote,
      };
    }
  }
}

function uiFromErrorCode(
  code: string | null | undefined,
  agentId: string | null | undefined,
): RunFailureUi {
  if (agentId === 'amr') {
    if (code === 'AMR_AUTH_REQUIRED') {
      return {
        primaryAction: 'authorize',
        // PRD「需要登录」type — shared title with the non-AMR sign-in case.
        titleKey: 'chat.runError.title.signInRequired',
        // "Open Design 智能体尚未登录，前往登录即可正常使用" — single CTA, no
        // AMR promotion (the agent already IS AMR). The authorize action reuses
        // the inline AmrLoginPill (sign-in + auto-retry on success).
        messageKey: 'chat.runError.signInMessage.amr',
        secondaryRetry: false,
        showSwitchCard: false,
      };
    }
    if (code === 'AMR_INSUFFICIENT_BALANCE') {
      return {
        primaryAction: 'recharge',
        titleKey: 'chat.runError.title.balance',
        messageKey: 'chat.amrError.balanceMessage',
        secondaryRetry: true,
        showSwitchCard: false,
      };
    }
    return {
      primaryAction: 'retry',
      titleKey: 'chat.runError.title.generic',
      messageKey: null,
      secondaryRetry: false,
      showSwitchCard: false,
    };
  }
  // Antigravity's auth flow is terminal-only — see the
  // `launch-terminal-auth` action comment for why. Without this branch
  // the user sees the daemon-emitted guidance text and would have to
  // open a terminal themselves; with it they get a one-click button
  // that opens Terminal.app / x-terminal-emulator / cmd with `agy`
  // running, and a Retry button to redo the chat after OAuth completes.
  if (agentId === 'antigravity') {
    if (code === 'AGENT_AUTH_REQUIRED') {
      return {
        primaryAction: 'launch-terminal-auth',
        titleKey: 'chat.runError.title.signInRequired',
        messageKey: null,
        secondaryRetry: true,
        showSwitchCard: false,
      };
    }
    // Quota: each Antigravity model has its own quota, so the action
    // is "open agy, switch model" rather than "sign in." Same handler
    // spawns the same terminal; only the label changes.
    if (code === 'RATE_LIMITED') {
      return {
        primaryAction: 'launch-terminal-switch-model',
        titleKey: 'chat.runError.title.rateLimited',
        messageKey: null,
        secondaryRetry: true,
        showSwitchCard: false,
      };
    }
  }
  // Agent-neutral: a mid-response connection drop (any agent) gets a clear,
  // localized "lost connection — retry" message instead of the raw SDK string.
  // Not an AMR-promotable case: the break is the user's own network path, which
  // switching model service wouldn't fix.
  if (code === 'AGENT_CONNECTION_DROPPED') {
    return {
      primaryAction: 'retry',
      titleKey: 'chat.runError.title.connectionDropped',
      messageKey: 'chat.connectionDropped',
      secondaryRetry: false,
      showSwitchCard: false,
    };
  }
  // Non-AMR sign-in required (any non-amr, non-antigravity agent — those two are
  // handled above). The agent's login lives in the user's own terminal, so Open
  // Design can't sign in for them: surface a "{agent} 尚未登录，请本地检查登录状态"
  // message, offer Retry as the primary action (re-run after they log in
  // locally), and promote AMR as the steadier alternative via the switch card.
  if (code === 'AGENT_AUTH_REQUIRED' || code === 'UNAUTHORIZED') {
    return {
      primaryAction: 'retry',
      titleKey: 'chat.runError.title.signInRequired',
      messageKey: 'chat.runError.signInMessage.other',
      secondaryRetry: false,
      showSwitchCard: true,
    };
  }
  const promote = typeof code === 'string' && PROMOTE_AMR_CODES.has(code);
  return {
    primaryAction: 'retry',
    titleKey: 'chat.runError.title.generic',
    messageKey: null,
    secondaryRetry: false,
    showSwitchCard: promote,
  };
}
