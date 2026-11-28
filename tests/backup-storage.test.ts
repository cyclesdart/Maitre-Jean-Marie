import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.cwd(), 'deploy/ovh/backup-storage.sh');
const SRC_SECRET = 'SRC_SECRET_VALUE_123';
const DST_SECRET = 'DST_SECRET_VALUE_456';
const HEARTBEAT = 'https://beat.example.test/PING_TOKEN';

const BASE_CONFIG: Record<string, string> = {
  SRC_ENDPOINT: 'https://s3.example.test',
  SRC_BUCKET: 'docs-src',
  SRC_ACCESS_KEY_ID: 'SRCKEY',
  SRC_SECRET_ACCESS_KEY: SRC_SECRET,
  DST_ENDPOINT: 'https://s3.gra.io.cloud.ovh.net',
  DST_REGION: 'gra',
  DST_BUCKET: 'docs-backup',
  DST_PREFIX: 'seaweedfs',
  DST_ACCESS_KEY_ID: 'DSTKEY',
  DST_SECRET_ACCESS_KEY: DST_SECRET,
  BACKUP_HEARTBEAT_URL: HEARTBEAT,
};

/** Faux `rclone` et faux `curl` : appels et variables RCLONE_CONFIG_* enregistrés, échec piloté par FAKE_RCLONE_FAIL. */
function sandbox(overrides: Record<string, string | null> = {}, mode: number | null = 0o600) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-storage-test-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'rclone'),
    `#!/usr/bin/env bash
{ printf '%s\\t' "$@"; printf '\\n'; } >> "$FAKE_RCLONE_LOG"
env | grep '^RCLONE_CONFIG' | sort >> "$FAKE_RCLONE_ENV"
case "$1" in
  lsf) case "$*" in *--files-only*) printf 'a/one.enc\\nb/two.enc\\nc/three.enc\\nd/four.enc\\n' ;; esac ;;
esac
[ "$FAKE_RCLONE_FAIL" = "$1" ] && exit 1
exit 0
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'curl'),
    `#!/usr/bin/env bash
printf '%s\\t' "$@" >> "$FAKE_CURL_LOG"; printf '\\n' >> "$FAKE_CURL_LOG"
exit 0
`,
    { mode: 0o755 }
  );
  const cfg: Record<string, string> = { ...BASE_CONFIG };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) delete cfg[k];
    else cfg[k] = v;
  }
  const config = path.join(dir, 'backup.env');
  fs.writeFileSync(config, Object.entries(cfg).map(([k, v]) => `${k}="${v}"`).join('\n') + '\n');
  if (mode !== null) fs.chmodSync(config, mode);
  const rcloneLog = path.join(dir, 'rclone.log');
  const rcloneEnv = path.join(dir, 'rclone-env.log');
  const curlLog = path.join(dir, 'curl.log');
  for (const f of [rcloneLog, rcloneEnv, curlLog]) fs.writeFileSync(f, '');
  const state = path.join(dir, 'state');
  const run = (args: string[] = [], env: Record<string, string> = {}) =>
    spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: dir,
        BACKUP_CONFIG: config,
        BACKUP_STATE_DIR: state,
        RCLONE_BIN: path.join(bin, 'rclone'),
        CURL_BIN: path.join(bin, 'curl'),
        FAKE_RCLONE_LOG: rcloneLog,
        FAKE_RCLONE_ENV: rcloneEnv,
        FAKE_CURL_LOG: curlLog,
        ...env,
      },
    });
  const read = (f: string) => fs.readFileSync(f, 'utf8');
  return { dir, state, run, rclone: () => read(rcloneLog), rcloneEnv: () => read(rcloneEnv), curl: () => read(curlLog) };
}

test('sauvegarde : copy --immutable, jamais de suppression, secrets hors des arguments', () => {
  const s = sandbox();
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  const calls = s.rclone();
  assert.match(calls, /^copy\tSRC:docs-src\tDST:docs-backup\/seaweedfs\t--immutable/m);
  assert.doesNotMatch(calls, /\b(sync|delete|deletefile|purge|move|moveto|cleanup)\b/);
  assert.ok(!calls.includes(SRC_SECRET) && !calls.includes(DST_SECRET), 'secret dans argv');
  assert.ok(!r.stdout.includes(SRC_SECRET) && !r.stderr.includes(DST_SECRET), 'secret dans la sortie');
  const env = s.rcloneEnv();
  assert.ok(env.includes(`RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY=${SRC_SECRET}`));
  assert.ok(env.includes(`RCLONE_CONFIG_DST_SECRET_ACCESS_KEY=${DST_SECRET}`));
  assert.ok(env.includes('RCLONE_CONFIG_SRC_ENDPOINT=https://s3.example.test'));
  assert.ok(env.includes('RCLONE_CONFIG_DST_REGION=gra'));
  assert.ok(env.includes('RCLONE_CONFIG_DST_NO_CHECK_BUCKET=true'));
  assert.ok(env.includes('RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true'));
  assert.ok(env.includes('RCLONE_CONFIG=/dev/null'));
  assert.match(fs.readFileSync(path.join(s.state, 'last-success'), 'utf8'), /ok$/m);
  assert.ok(s.curl().includes(HEARTBEAT), 'signal de vie attendu');
});

test('sauvegarde en échec : code non nul, aucun signal de vie, échec enregistré', () => {
  const s = sandbox();
  const r = s.run([], { FAKE_RCLONE_FAIL: 'copy' });
  assert.notEqual(r.status, 0);
  assert.equal(s.curl(), '');
  assert.ok(fs.existsSync(path.join(s.state, 'last-failure')));
  assert.ok(!fs.existsSync(path.join(s.state, 'last-success')));
  assert.ok(!fs.existsSync(path.join(s.state, 'lock')), 'verrou libéré');
});

test('sans signal de vie configuré : aucun appel curl', () => {
  const s = sandbox({ BACKUP_HEARTBEAT_URL: '' });
  assert.equal(s.run().status, 0);
  assert.equal(s.curl(), '');
});

test('refus : fichier de configuration trop ouvert, valeur REPLACE_, clé manquante, clé inconnue', () => {
  const open = sandbox({}, 0o644);
  const r1 = open.run();
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /chmod 600/);
  assert.equal(open.rclone(), '');

  const placeholder = sandbox({ DST_ACCESS_KEY_ID: 'REPLACE_WITH_OVH_ACCESS_KEY' });
  const r2 = placeholder.run();
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /REPLACE_/);
  assert.equal(placeholder.rclone(), '');

  const missing = sandbox({ DST_BUCKET: null });
  const r3 = missing.run();
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr, /DST_BUCKET/);

  const unknown = sandbox({ DELETE_EVERYTHING: 'yes' });
  const r4 = unknown.run();
  assert.notEqual(r4.status, 0);
  assert.match(r4.stderr, /clé inconnue/);
  assert.equal(unknown.rclone(), '');
});

test('refus : destination identique à la source, destination non HTTPS', () => {
  const same = sandbox({ DST_ENDPOINT: 'https://s3.example.test', DST_BUCKET: 'docs-src' });
  const r1 = same.run();
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /identiques/);
  assert.equal(same.rclone(), '');

  const http = sandbox({ DST_ENDPOINT: 'http://s3.gra.io.cloud.ovh.net' });
  const r2 = http.run();
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /https/);
});

test('verrou : une sauvegarde déjà en cours bloque la suivante', () => {
  const s = sandbox();
  fs.mkdirSync(path.join(s.state, 'lock'), { recursive: true });
  const r = s.run();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /déjà en cours/);
  assert.equal(s.rclone(), '');
});

test('--check : liste les deux côtés, ne copie rien', () => {
  const s = sandbox();
  const r = s.run(['--check']);
  assert.equal(r.status, 0, r.stderr);
  const calls = s.rclone();
  assert.match(calls, /^lsf\t--max-depth\t1\tSRC:docs-src/m);
  assert.match(calls, /^lsf\t--max-depth\t1\tDST:docs-backup\/seaweedfs/m);
  assert.doesNotMatch(calls, /^copy/m);
  assert.equal(s.curl(), '');
  const bad = sandbox();
  assert.notEqual(bad.run(['--check'], { FAKE_RCLONE_FAIL: 'lsf' }).status, 0);
});

test('--verify : rclone check --one-way, échec propagé', () => {
  const s = sandbox();
  assert.equal(s.run(['--verify']).status, 0);
  assert.match(s.rclone(), /^check\tSRC:docs-src\tDST:docs-backup\/seaweedfs\t--one-way/m);
  const bad = sandbox();
  const r = bad.run(['--verify'], { FAKE_RCLONE_FAIL: 'check' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /écart/);
});

test('--restore-test : restaure 3 objets dans un dossier vide, refuse un dossier non vide', () => {
  const s = sandbox();
  const out = path.join(s.dir, 'restore');
  const r = s.run(['--restore-test', out]);
  assert.equal(r.status, 0, r.stderr);
  const copies = s.rclone().split('\n').filter((l) => l.startsWith('copyto'));
  assert.equal(copies.length, 3);
  assert.match(copies[0], /^copyto\tDST:docs-backup\/seaweedfs\/a\/one\.enc\t.*\/restore\/a\/one\.enc/);
  assert.doesNotMatch(s.rclone(), /four\.enc/);

  const full = sandbox();
  const dirty = path.join(full.dir, 'dirty');
  fs.mkdirSync(dirty);
  fs.writeFileSync(path.join(dirty, 'x'), 'x');
  const r2 = full.run(['--restore-test', dirty]);
  assert.notEqual(r2.status, 0);
  assert.doesNotMatch(full.rclone(), /copyto/);

  assert.notEqual(sandbox().run(['--restore-test']).status, 0);
});

test('--status et option inconnue', () => {
  const s = sandbox();
  assert.match(s.run(['--status']).stdout, /dernier success : jamais/);
  s.run();
  assert.match(s.run(['--status']).stdout, /dernier success : \d{4}-\d{2}-\d{2}T.*ok/);
  const r = s.run(['--nimporte']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /option inconnue/);
});
