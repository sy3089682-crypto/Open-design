import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ZCODE_PROVIDER_ID,
  resolveZcodeSavedProvider,
} from '../../src/runtimes/zcode-config.js';

function writeConfig(config: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'od-zcode-config-'));
  const file = path.join(dir, 'config.json');
  writeFileSync(file, JSON.stringify(config), 'utf8');
  return file;
}

describe('resolveZcodeSavedProvider', () => {
  it('uses builtin:bigmodel by default and maps the saved API-key provider into app-server upsert shape', () => {
    const configPath = writeConfig({
      provider: {
        [DEFAULT_ZCODE_PROVIDER_ID]: {
          kind: 'anthropic',
          source: 'custom',
          options: {
            apiKey: 'saved-key',
            baseURL: 'https://open.bigmodel.cn/api/anthropic',
          },
          models: {
            'GLM-5.2': {},
            'GLM-5.2-Air': {},
          },
        },
      },
    });

    expect(resolveZcodeSavedProvider({ configPath })).toEqual({
      model: {
        providerId: DEFAULT_ZCODE_PROVIDER_ID,
        modelId: 'GLM-5.2',
      },
      provider: {
        providerId: DEFAULT_ZCODE_PROVIDER_ID,
        kind: 'anthropic',
        source: 'custom',
        baseURL: 'https://open.bigmodel.cn/api/anthropic',
        apiKey: { source: 'inline', value: 'saved-key' },
        models: [{ modelId: 'GLM-5.2' }, { modelId: 'GLM-5.2-Air' }],
      },
    });
  });

  it('falls back to the first saved provider and honors an explicit model', () => {
    const configPath = writeConfig({
      provider: {
        'custom:zai': {
          kind: 'anthropic',
          options: {
            apiKey: 'zai-key',
            baseURL: 'https://api.z.ai/api/anthropic',
          },
          models: {
            'GLM-5.2': {},
          },
        },
      },
    });

    expect(resolveZcodeSavedProvider({ configPath, modelId: 'GLM-5.2-Flash' })).toMatchObject({
      model: {
        providerId: 'custom:zai',
        modelId: 'GLM-5.2-Flash',
      },
      provider: {
        providerId: 'custom:zai',
        source: 'custom',
        apiKey: { source: 'inline', value: 'zai-key' },
        models: [{ modelId: 'GLM-5.2-Flash' }, { modelId: 'GLM-5.2' }],
      },
    });
  });

  it('honors an explicit provider id', () => {
    const configPath = writeConfig({
      provider: {
        [DEFAULT_ZCODE_PROVIDER_ID]: {
          options: { apiKey: 'bigmodel-key' },
          models: { 'GLM-5.2': {} },
        },
        'custom:zai': {
          options: { apiKey: 'zai-key' },
          models: { 'GLM-Z1': {} },
        },
      },
    });

    expect(resolveZcodeSavedProvider({ configPath, providerId: 'custom:zai' })).toMatchObject({
      model: {
        providerId: 'custom:zai',
        modelId: 'GLM-Z1',
      },
      provider: {
        providerId: 'custom:zai',
        apiKey: { source: 'inline', value: 'zai-key' },
      },
    });
  });

  it('fails clearly when the selected provider has no saved API key', () => {
    const configPath = writeConfig({
      provider: {
        [DEFAULT_ZCODE_PROVIDER_ID]: {
          models: { 'GLM-5.2': {} },
        },
      },
    });

    expect(() => resolveZcodeSavedProvider({ configPath })).toThrow(
      'does not have a saved API key',
    );
  });
});
