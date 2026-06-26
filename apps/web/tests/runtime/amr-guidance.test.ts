import { describe, expect, it } from 'vitest';
import { amrRechargeUrlForProfile, resolveRunFailureUi } from '../../src/runtime/amr-guidance';

describe('amrRechargeUrlForProfile', () => {
  it('matches the selected AMR profile wallet origin', () => {
    expect(amrRechargeUrlForProfile('prod')).toBe(
      'https://open-design.ai/amr/wallet?source=open_design',
    );
    expect(amrRechargeUrlForProfile('test')).toBe(
      'https://vela.powerformer.net/wallet?source=open_design',
    );
    expect(amrRechargeUrlForProfile('local')).toBe(
      'http://localhost:5173/wallet?source=open_design',
    );
    expect(amrRechargeUrlForProfile(' unknown ')).toBe(
      'https://open-design.ai/amr/wallet?source=open_design',
    );
  });
});

describe('resolveRunFailureUi', () => {
  // RATE_LIMITED / UPSTREAM_UNAVAILABLE: promote AMR + plain retry, raw error
  // copy (no override). The auth codes (AGENT_AUTH_REQUIRED / UNAUTHORIZED) also
  // promote AMR but carry sign-in copy — covered by a dedicated test below.
  it('promotes AMR (switch card) for non-AMR model/quota errors', () => {
    for (const code of ['RATE_LIMITED', 'UPSTREAM_UNAVAILABLE']) {
      const ui = resolveRunFailureUi(code, 'claude');
      expect(ui.showSwitchCard).toBe(true);
      expect(ui.primaryAction).toBe('retry');
      expect(ui.messageKey).toBeNull();
    }
    expect(resolveRunFailureUi('UNAUTHORIZED', null).showSwitchCard).toBe(true);
  });

  it('shows plain retry (no card) for generic non-AMR failures', () => {
    const ui = resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'claude');
    expect(ui).toMatchObject({ primaryAction: 'retry', showSwitchCard: false, messageKey: null });
    expect(resolveRunFailureUi('AGENT_UNAVAILABLE', 'codex').showSwitchCard).toBe(false);
  });

  it('localizes a mid-stream connection drop for any agent, no AMR promotion', () => {
    for (const agent of ['claude', 'codex', null]) {
      const ui = resolveRunFailureUi('AGENT_CONNECTION_DROPPED', agent);
      expect(ui).toMatchObject({
        primaryAction: 'retry',
        messageKey: 'chat.connectionDropped',
        secondaryRetry: false,
        showSwitchCard: false,
      });
    }
  });

  it('offers authorize-and-retry for an unauthorized AMR run (sign-in copy, no card)', () => {
    const ui = resolveRunFailureUi('AMR_AUTH_REQUIRED', 'amr');
    expect(ui).toMatchObject({
      primaryAction: 'authorize',
      titleKey: 'chat.runError.title.signInRequired',
      // AMR-specific sign-in copy; single CTA, no AMR promotion card.
      messageKey: 'chat.runError.signInMessage.amr',
      secondaryRetry: false,
      showSwitchCard: false,
    });
  });

  // PRD "需要登录" — non-AMR agents. Open Design can't sign in for them (their
  // login lives in the user's own terminal), so the card shows the {agent}
  // sign-in copy, a plain Retry primary, and promotes AMR via the switch card.
  it('shows sign-in copy + retry + AMR promotion for non-AMR AGENT_AUTH_REQUIRED / UNAUTHORIZED', () => {
    for (const code of ['AGENT_AUTH_REQUIRED', 'UNAUTHORIZED']) {
      for (const agent of ['claude', 'codex', 'cursor-agent', 'deepseek']) {
        const ui = resolveRunFailureUi(code, agent);
        expect(ui).toMatchObject({
          primaryAction: 'retry',
          titleKey: 'chat.runError.title.signInRequired',
          messageKey: 'chat.runError.signInMessage.other',
          secondaryRetry: false,
          showSwitchCard: true,
        });
      }
    }
  });

  // AMR's own auth code must NOT fall into the non-AMR sign-in branch.
  it('does not give an AMR run the non-AMR sign-in copy', () => {
    expect(resolveRunFailureUi('AMR_AUTH_REQUIRED', 'amr').messageKey).not.toBe(
      'chat.runError.signInMessage.other',
    );
  });

  it('offers recharge + manual retry for an out-of-balance AMR run', () => {
    const ui = resolveRunFailureUi('AMR_INSUFFICIENT_BALANCE', 'amr');
    expect(ui).toMatchObject({
      primaryAction: 'recharge',
      messageKey: 'chat.amrError.balanceMessage',
      secondaryRetry: true,
      showSwitchCard: false,
    });
  });

  it('falls back to plain retry for other AMR failures', () => {
    const ui = resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'amr');
    expect(ui).toMatchObject({ primaryAction: 'retry', showSwitchCard: false });
  });

  // PR #3157: Antigravity's `agy -p` cannot complete Google Sign-In on
  // its own — the OAuth callback page asks the user to paste an auth
  // code back into agy, but print mode has no input field. The auth
  // banner offers a one-click "Sign in via terminal" button that
  // spawns a system Terminal running `agy`. Pin both the action type
  // AND `secondaryRetry: true` because OAuth completes externally and
  // we can't auto-retry from the daemon side — the manual Retry
  // button next to the launcher is the only way back to the chat run.
  it('offers launch-terminal-auth + manual retry for antigravity AGENT_AUTH_REQUIRED', () => {
    const ui = resolveRunFailureUi('AGENT_AUTH_REQUIRED', 'antigravity');
    expect(ui).toMatchObject({
      primaryAction: 'launch-terminal-auth',
      messageKey: null,
      secondaryRetry: true,
      showSwitchCard: false,
    });
  });

  // Antigravity's per-model quota: each model (Gemini 3 Pro / Flash,
  // Claude 4.6, GPT-OSS) has its own quota and the user has to switch
  // models in agy's TUI because there's no `--model` flag (upstream
  // #35). RATE_LIMITED gets the same terminal-launch handler as
  // AGENT_AUTH_REQUIRED — only the button label changes ("Switch
  // model in terminal" vs "Sign in via terminal"). Pin both action
  // type AND `secondaryRetry: true` since model switching happens
  // out-of-band and we can't auto-retry from the daemon side.
  it('offers launch-terminal-switch-model + manual retry for antigravity RATE_LIMITED', () => {
    const ui = resolveRunFailureUi('RATE_LIMITED', 'antigravity');
    expect(ui).toMatchObject({
      primaryAction: 'launch-terminal-switch-model',
      messageKey: null,
      secondaryRetry: true,
      showSwitchCard: false,
    });
  });

  // Other antigravity failure codes must NOT promote the terminal
  // launcher — it's specific to the OAuth-missing and quota-reached
  // cases. A generic `AGENT_EXECUTION_FAILED` should fall back to
  // plain retry.
  it('does NOT promote launch-terminal-auth for non-auth/quota antigravity failures', () => {
    const ui = resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'antigravity');
    expect(ui.primaryAction).toBe('retry');
    expect(ui.primaryAction).not.toBe('launch-terminal-auth');
    expect(ui.primaryAction).not.toBe('launch-terminal-switch-model');
  });

  // Other agents hitting AGENT_AUTH_REQUIRED must NOT see the
  // terminal launcher — agy's specific OAuth quirk is what motivates
  // it; cursor-agent / deepseek / claude have different sign-in
  // shapes (own CLI subcommand / API key env var / OAuth on first run).
  it('does NOT promote launch-terminal-auth for non-antigravity auth failures', () => {
    for (const agent of ['claude', 'cursor-agent', 'deepseek', 'codex']) {
      const ui = resolveRunFailureUi('AGENT_AUTH_REQUIRED', agent);
      expect(ui.primaryAction).not.toBe('launch-terminal-auth');
    }
  });
});

// #3408 §5: the daemon's canonical `user_action` is the authoritative CTA
// signal. The resolver must prefer it over re-deriving from the raw error code,
// and fall back to the code map only when it is absent or `none`. The
// `user_action` value list mirrors the daemon classifier's
// `TrackingRunFailureUserAction` union so the two layers can't drift.
describe('resolveRunFailureUi — daemon user_action drives the CTA', () => {
  it('maps every user_action to the expected primary action', () => {
    // [userAction, agentId, expected primaryAction]
    const cases: Array<[string, string | null, string]> = [
      ['retry', 'claude', 'retry'],
      ['login', 'amr', 'authorize'],
      ['login', 'antigravity', 'launch-terminal-auth'],
      ['login', 'claude', 'retry'],
      ['recharge', 'amr', 'recharge'],
      ['switch_model', 'claude', 'switch-model'],
      ['switch_model', 'antigravity', 'launch-terminal-switch-model'],
      ['switch_model', 'amr', 'switch-model'],
      ['reduce_context', 'claude', 'reduce-context'],
      ['install_cli', 'claude', 'retry'],
      ['fix_config', 'claude', 'retry'],
    ];
    for (const [userAction, agentId, expected] of cases) {
      const ui = resolveRunFailureUi('AGENT_EXECUTION_FAILED', agentId, {
        userAction: userAction as never,
      });
      expect(ui.primaryAction).toBe(expected);
    }
  });

  it('promotes the AMR switch card for non-AMR switch_model, not for AMR itself', () => {
    expect(
      resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'claude', {
        userAction: 'switch_model',
      }).showSwitchCard,
    ).toBe(true);
    expect(
      resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'amr', {
        userAction: 'switch_model',
      }).showSwitchCard,
    ).toBe(false);
  });

  it('names the failure type for the new context/model classes', () => {
    expect(
      resolveRunFailureUi(null, 'claude', { userAction: 'reduce_context' })
        .titleKey,
    ).toBe('chat.runError.title.promptTooLarge');
    expect(
      resolveRunFailureUi(null, 'claude', { userAction: 'switch_model' })
        .titleKey,
    ).toBe('chat.runError.title.modelUnavailable');
  });

  it('keeps the Antigravity RATE_LIMITED terminal switch-model CTA even when classified retry', () => {
    // Regression: the daemon classifies retryable rate limits as
    // user_action 'retry'. Without the code-specific override ahead of the
    // user_action routing, a classified Antigravity RATE_LIMITED run would fall
    // to the generic retry card and lose agy's terminal model switcher.
    const ui = resolveRunFailureUi('RATE_LIMITED', 'antigravity', {
      userAction: 'retry',
    });
    expect(ui.primaryAction).toBe('launch-terminal-switch-model');
    expect(ui.titleKey).toBe('chat.runError.title.rateLimited');
    expect(ui.secondaryRetry).toBe(true);
    expect(ui.showSwitchCard).toBe(false);
  });

  it('lets a classified user_action beat the raw-code map', () => {
    // The bare code would resolve to a plain generic retry with no card; the
    // daemon-decided user_action takes precedence.
    const byCode = resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'claude');
    expect(byCode.primaryAction).toBe('retry');
    expect(byCode.showSwitchCard).toBe(false);

    const byAction = resolveRunFailureUi('AGENT_EXECUTION_FAILED', 'claude', {
      userAction: 'switch_model',
    });
    expect(byAction.primaryAction).toBe('switch-model');
    expect(byAction.showSwitchCard).toBe(true);
  });

  it('falls through to the code map when no user_action is supplied', () => {
    // An unclassified run (older daemon) must resolve exactly like the 2-arg
    // form — here the AMR balance code still yields the recharge CTA.
    const withEmptyClassification = resolveRunFailureUi(
      'AMR_INSUFFICIENT_BALANCE',
      'amr',
      { failureCategory: null, userAction: null },
    );
    expect(withEmptyClassification).toEqual(
      resolveRunFailureUi('AMR_INSUFFICIENT_BALANCE', 'amr'),
    );
    expect(withEmptyClassification.primaryAction).toBe('recharge');
  });

  it('falls through on the partial-classification edge (category set, user_action none/absent)', () => {
    // The daemon landed a category but no actionable user_action. The CTA must
    // still reach the code map rather than rendering a blank action.
    const noneAction = resolveRunFailureUi('AMR_INSUFFICIENT_BALANCE', 'amr', {
      failureCategory: 'insufficient_balance',
      userAction: 'none',
    });
    expect(noneAction.primaryAction).toBe('recharge');

    const absentAction = resolveRunFailureUi('RATE_LIMITED', 'claude', {
      failureCategory: 'rate_limit',
    });
    expect(absentAction.primaryAction).toBe('retry');
    expect(absentAction.showSwitchCard).toBe(true);
  });
});
