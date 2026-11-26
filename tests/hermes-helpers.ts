import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Must be called BEFORE importing any server module (sets env, like the other test files). */
export function prepareHermesTestEnv(name: string): { sqlitePath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `patrimoine-${name}-`));
  const sqlitePath = path.join(root, `${name}.db`);
  process.env.NODE_ENV = 'test';
  process.env.GEMINI_API_KEY = '';
  process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  process.env.TEST_SQLITE_PATH = sqlitePath;
  process.env.LOCAL_ENCRYPTED_DIR = path.join(root, 'encrypted-objects');
  process.env.DOC_ENCRYPTION_KEY_ID = `kek-${name}-v1`;
  process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
  process.env.ENABLE_DEMO_AUTH = 'false';
  process.env.HERMES_ENABLED = 'true';
  process.env.HERMES_MODEL = 'fake';
  return { sqlitePath };
}
