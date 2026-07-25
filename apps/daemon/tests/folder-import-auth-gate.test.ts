import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerImportRoutes } from '../src/import-export-routes.js';
import { resetDesktopAuthForTests } from '../src/desktop-auth.js';

/**
 * Tests for the folder-import / working-dir auth gate (issue #5480).
 *
 * When isDesktopAuthGateActive() returns false (non-desktop mode), both
 * POST /api/import/folder and POST /api/projects/:id/working-dir must
 * reject requests that lack a browser Origin header, preventing arbitrary
 * directory binding by non-browser local processes.
 */
describe('folder import auth gate (issue #5480)', () => {
  let app: express.Express;

  function createApp() {
    const app = express();
    app.use(express.json());

    // Minimal mock context that satisfies the route registrar.
    const ctx: any = {
      db: {},
      http: {
        sendApiError: (res: any, status: number, _code: string, message: string) => {
          res.status(status).json({ error: message });
        },
      },
      uploads: { importUpload: () => [] },
      node: { fs, path: require('node:path') },
      ids: { randomId: () => 'test-id' },
      paths: { PROJECTS_DIR: '/tmp/projects', RUNTIME_DATA_DIR_CANONICAL: '/tmp/data' },
      imports: {
        importClaudeDesignZip: vi.fn(),
        projectDir: vi.fn(() => '/tmp/projects/test'),
        detectEntryFile: vi.fn(async () => null),
      },
      auth: {
        consumedImportNonces: new Map(),
        desktopAuthSecret: () => null,
        isDesktopAuthGateActive: () => false, // non-desktop mode
        pruneExpiredImportNonces: vi.fn(),
        verifyDesktopImportToken: vi.fn(),
      },
      projectStore: {
        getProject: vi.fn(() => ({ id: 'test-id', metadata: {} })),
        insertProject: vi.fn(),
        updateProject: vi.fn(() => ({ id: 'test-id', metadata: {} })),
      },
      conversations: { insertConversation: vi.fn() },
      projectFiles: { setTabs: vi.fn() },
      validation: { validateProjectDesignSystemId: vi.fn(() => null) },
    };

    registerImportRoutes(app, ctx);
    return app;
  }

  beforeEach(() => {
    resetDesktopAuthForTests();
    app = createApp();
  });

  afterEach(() => {
    resetDesktopAuthForTests();
  });

  describe('POST /api/import/folder', () => {
    it('rejects requests without Origin header (non-browser client)', async () => {
      const res = await request(app)
        .post('/api/import/folder')
        .send({ baseDir: '/tmp' });
      expect(res.status).toBe(403);
      expect(res.body.error).toContain('browser origin');
    });

    it('accepts requests with a browser Origin header', async () => {
      const res = await request(app)
        .post('/api/import/folder')
        .set('Origin', 'http://localhost:3000')
        .send({ baseDir: '/tmp' });
      // Should NOT get 403 — it may get 400 for other validation reasons,
      // but must not be blocked by the auth gate.
      expect(res.status).not.toBe(403);
    });
  });

  describe('POST /api/projects/:id/working-dir', () => {
    it('rejects requests without Origin header (non-browser client)', async () => {
      const res = await request(app)
        .post('/api/projects/test-id/working-dir')
        .send({ baseDir: '/tmp' });
      expect(res.status).toBe(403);
      expect(res.body.error).toContain('browser origin');
    });

    it('accepts requests with a browser Origin header', async () => {
      const res = await request(app)
        .post('/api/projects/test-id/working-dir')
        .set('Origin', 'http://localhost:3000')
        .send({ baseDir: '/tmp' });
      expect(res.status).not.toBe(403);
    });
  });
});
