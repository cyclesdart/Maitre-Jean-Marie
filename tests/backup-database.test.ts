import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.cwd(), 'deploy/ovh/backup-database.sh');
const DB_PASSWORD = 'DB_PASSWORD_VALUE_123';
const PASSPHRASE = 'PASSPHRASE_VALUE_0123456789';
const DST_SECRET = 'DST_SECRET_VALUE_456';
const HEARTBEAT = 'https://beat.example.test/DB_PING_TOKEN';

const DB_CONFIG: Record<string, string> = {
  DB_HOST: 'aws-0-eu-west-3.pooler.supabase.com',
  DB_PORT: '5432',
  DB_NAME: 'postgres',
  DB_USER: 'lrp_backup.projetref',
  DB_PASSWORD,
  DB_SSLMODE: 'require',
  DB_BACKUP_PASSPHRASE: PASSPHRASE,
  BACKUP_DB_HEARTBEAT_URL: HEARTBEAT,
};
const DST_CONFIG: Record<string, string> = {
  SRC_ENDPOINT: 'https://s3.example.test',
  SRC_BUCKET: 'docs-src',
  SRC_ACCESS_KEY_ID: 'SRCKEY',
  SRC_SECRET_ACCESS_KEY: 'SRC_SECRET_IGNORED',
  DST_ENDPOINT: 'https://s3.gra.io.cloud.ovh.net',
  DST_REGION: 'gra',
  DST_BUCKET: 'lrp-backup',
  DST_PREFIX: 'seaweedfs',
  DST_ACCESS_KEY_ID: 'DSTKEY',
  DST_SECRET_ACCESS_KEY: DST_SECRET,
};

function writeEnv(file: string, cfg: Record<string, string>, mode: number) {
  fs.writeFileSync(file, Object.entries(cfg).map(([k, v]) => `${k}="${v}"`).join('\n') + '\n');
  fs.chmodSync(file, mode);
}

/** Faux docker (pg_dump / pg_restore / psql) et faux rclone dont « DST: » est un dossier local. */
function sandbox(dbOver: Record<string, string | null> = {}, dstOver: Record<string, string | null> = {}, dbMode = 0o600) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-db-test-'));
  const bin = path.join(dir, 'bin');
  const remote = path.join(dir, 'remote');
  fs.mkdirSync(bin);
  fs.mkdirSync(remote);
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/usr/bin/env bash
# docker run --rm -i -e PGPASSWORD -e PGSSLMODE IMAGE TOOL ...
{ printf '%s\\t' "$@"; printf '\\n'; } >> "$FAKE_DOCKER_LOG"
echo "PGPASSWORD=\${PGPASSWORD:+set} PGSSLMODE=$PGSSLMODE" >> "$FAKE_DOCKER_ENV"
tool="$9"
case "$tool" in
  pg_dump)
    [ "$FAKE_DUMP_FAIL" = "1" ] && exit 1
    if [ "$FAKE_DUMP_TINY" = "1" ]; then printf 'PGDMP'; exit 0; fi
    printf 'PGDMP\\n'
    for i in $(seq 1 200); do printf 'COPY public.cases VALUES (secret-personal-data-%s);\\n' "$i"; done ;;
  pg_restore)
    first="$(head -c 5)"
    [ "$first" = "PGDMP" ] || { echo "pg_restore: not a valid archive" >&2; exit 1; }
    [ "$FAKE_NO_TABLES" = "1" ] && { echo "; Archive created"; exit 0; }
    echo "1; 0 16385 TABLE DATA public cases postgres"
    echo "2; 0 16390 TABLE DATA public users postgres" ;;
  psql) printf '%s\\n' "\${FAKE_PSQL_OUT:-lrp_backup f 12}" ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'rclone'),
    `#!/usr/bin/env bash
{ printf '%s\\t' "$@"; printf '\\n'; } >> "$FAKE_RCLONE_LOG"
env | grep '^RCLONE_CONFIG' | sort >> "$FAKE_RCLONE_ENV"
[ "$FAKE_RCLONE_FAIL" = "$1" ] && exit 1
case "$1" in
  lsf) ls "$FAKE_REMOTE" ;;
  copyto)
    case "$2" in
      DST:*) cp "$FAKE_REMOTE/$(basename "$2")" "$3" ;;
      *) cp "$2" "$FAKE_REMOTE/$(basename "$3")" ;;
    esac ;;
esac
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
  const db = { ...DB_CONFIG };
  for (const [k, v] of Object.entries(dbOver)) { if (v === null) delete db[k]; else db[k] = v; }
  const dst = { ...DST_CONFIG };
  for (const [k, v] of Object.entries(dstOver)) { if (v === null) delete dst[k]; else dst[k] = v; }
  const dbFile = path.join(dir, 'backup-db.env');
  const dstFile = path.join(dir, 'backup.env');
  writeEnv(dbFile, db, dbMode);
  writeEnv(dstFile, dst, 0o600);
  const logs = { docker: path.join(dir, 'docker.log'), dockerEnv: path.join(dir, 'docker-env.log'), rclone: path.join(dir, 'rclone.log'), rcloneEnv: path.join(dir, 'rclone-env.log'), curl: path.join(dir, 'curl.log') };
  for (const f of Object.values(logs)) fs.writeFileSync(f, '');
  const state = path.join(dir, 'state');
  const run = (args: string[] = [], env: Record<string, string> = {}) =>
    spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: dir,
        BACKUP_DB_CONFIG: dbFile,
        BACKUP_CONFIG: dstFile,
        BACKUP_STATE_DIR: state,
        DOCKER_BIN: path.join(bin, 'docker'),
        RCLONE_BIN: path.join(bin, 'rclone'),
        CURL_BIN: path.join(bin, 'curl'),
        FAKE_DOCKER_LOG: logs.docker,
        FAKE_DOCKER_ENV: logs.dockerEnv,
        FAKE_RCLONE_LOG: logs.rclone,
        FAKE_RCLONE_ENV: logs.rcloneEnv,
        FAKE_CURL_LOG: logs.curl,
        FAKE_REMOTE: remote,
        ...env,
      },
    });
  const read = (f: string) => fs.readFileSync(f, 'utf8');
  return {
    dir, state, remote, dbFile, run,
    docker: () => read(logs.docker), dockerEnv: () => read(logs.dockerEnv),
    rclone: () => read(logs.rclone), rcloneEnv: () => read(logs.rcloneEnv), curl: () => read(logs.curl),
    remoteFiles: () => fs.readdirSync(remote).sort(),
  };
}

test('sauvegarde : dump, contrôle, chiffrement, envoi immuable vers database-backups/', () => {
  const s = sandbox();
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);

  const files = s.remoteFiles();
  assert.equal(files.length, 2);
  const enc = files.find((f) => f.endsWith('.dump.enc'))!;
  assert.match(enc, /^lrp-db-\d{8}T\d{6}Z\.dump\.enc$/);
  assert.ok(files.includes(`${enc}.sha256`));

  const blob = fs.readFileSync(path.join(s.remote, enc));
  assert.ok(!blob.includes('PGDMP'), 'dump en clair envoyé');
  assert.ok(!blob.includes('secret-personal-data'), 'données en clair dans le fichier envoyé');

  const calls = s.rclone();
  assert.match(calls, new RegExp(`copyto\\t.*${enc}\\tDST:lrp-backup/database-backups/${enc}\\t--immutable`));
  assert.doesNotMatch(calls, /\b(sync|delete|deletefile|purge|move|moveto|cleanup)\b/);

  const dockerCall = s.docker();
  assert.match(dockerCall, /pg_dump\t--host\taws-0-eu-west-3\.pooler\.supabase\.com\t--port\t5432\t--username\tlrp_backup\.projetref\t--dbname\tpostgres\t--format=custom\t--schema=public\t--no-owner\t--no-acl/);
  assert.match(dockerCall, /-e\tPGPASSWORD\t-e\tPGSSLMODE\tpostgres:17-alpine\t/);
  assert.match(s.dockerEnv(), /PGPASSWORD=set PGSSLMODE=require/);

  for (const secret of [DB_PASSWORD, PASSPHRASE, DST_SECRET]) {
    assert.ok(!dockerCall.includes(secret) && !calls.includes(secret), `secret dans argv : ${secret}`);
    assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), `secret dans la sortie : ${secret}`);
  }
  assert.ok(s.rcloneEnv().includes(`RCLONE_CONFIG_DST_SECRET_ACCESS_KEY=${DST_SECRET}`));
  assert.ok(!s.rcloneEnv().includes('SRC_SECRET_IGNORED'));
  assert.match(fs.readFileSync(path.join(s.state, 'last-db-success'), 'utf8'), /ok lrp-db-/);
  assert.ok(s.curl().includes(HEARTBEAT));
  assert.deepEqual(fs.readdirSync(s.state).filter((f) => f.startsWith('work.')), [], 'dossier temporaire (dump en clair) supprimé');
  assert.ok(!fs.existsSync(path.join(s.state, 'db-lock')));
});

test('verify-latest : empreinte, déchiffrement et relecture du dump réellement chiffré', () => {
  const s = sandbox();
  assert.equal(s.run().status, 0);
  const r = s.run(['--verify-latest']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /empreinte conforme, déchiffrement réussi, 2 tables de données/);
});

test('verify-latest : sauvegarde altérée ou mauvaise phrase de chiffrement détectées', () => {
  const s = sandbox();
  assert.equal(s.run().status, 0);
  const enc = s.remoteFiles().find((f) => f.endsWith('.dump.enc'))!;
  const p = path.join(s.remote, enc);
  const original = fs.readFileSync(p);

  const tampered = Buffer.from(original);
  tampered[tampered.length - 1] ^= 0xff;
  fs.writeFileSync(p, tampered);
  const r1 = s.run(['--verify-latest']);
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /empreinte différente/);

  fs.writeFileSync(p, original);
  const wrong = fs.readFileSync(s.dbFile, 'utf8').replace(PASSPHRASE, 'AUTRE_PHRASE_0123456789_X');
  fs.writeFileSync(s.dbFile, wrong);
  const r2 = s.run(['--verify-latest']);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /déchiffrement impossible|pas lisible/);
});

test('verify-latest : aucune sauvegarde présente', () => {
  const s = sandbox();
  const r = s.run(['--verify-latest']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /aucune sauvegarde/);
});

test('échecs : rien n\'est envoyé, échec enregistré, aucun signal de vie, aucun reste en clair', () => {
  const cases: Array<[string, Record<string, string>, RegExp]> = [
    ['pg_dump en échec', { FAKE_DUMP_FAIL: '1' }, /pg_dump a échoué/],
    ['dump minuscule', { FAKE_DUMP_TINY: '1' }, /anormalement petit/],
    ['dump sans table', { FAKE_NO_TABLES: '1' }, /aucune table de données/],
  ];
  for (const [label, env, msg] of cases) {
    const s = sandbox();
    const r = s.run([], env);
    assert.notEqual(r.status, 0, label);
    assert.match(r.stderr, msg, label);
    assert.deepEqual(s.remoteFiles(), [], `${label} : fichier envoyé`);
    assert.equal(s.curl(), '', `${label} : signal de vie`);
    assert.ok(fs.existsSync(path.join(s.state, 'last-db-failure')), label);
    assert.ok(!fs.existsSync(path.join(s.state, 'last-db-success')), label);
    assert.deepEqual(fs.readdirSync(s.state).filter((f) => f.startsWith('work.')), [], `${label} : reste temporaire`);
    assert.ok(!fs.existsSync(path.join(s.state, 'db-lock')), `${label} : verrou`);
  }
  const up = sandbox();
  const r = up.run([], { FAKE_RCLONE_FAIL: 'copyto' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /envoi vers OVH a échoué/);
  assert.equal(up.curl(), '');
});

test('refus de configuration : rien n\'est exécuté', () => {
  const cases: Array<[string, ReturnType<typeof sandbox>, RegExp]> = [
    ['fichier trop ouvert', sandbox({}, {}, 0o644), /chmod 600/],
    ['valeur REPLACE_', sandbox({ DB_PASSWORD: 'REPLACE_WITH_LRP_BACKUP_PASSWORD' }), /REPLACE_/],
    ['pooler transaction', sandbox({ DB_PORT: '6543' }), /6543/],
    ['SSL désactivé', sandbox({ DB_SSLMODE: 'disable' }), /DB_SSLMODE/],
    ['SSL prefer', sandbox({ DB_SSLMODE: 'prefer' }), /DB_SSLMODE/],
    ['phrase trop courte', sandbox({ DB_BACKUP_PASSPHRASE: 'courte' }), /trop courte/],
    ['clé inconnue', sandbox({ DROP_TABLES: 'yes' }), /clé inconnue/],
    ['clé manquante', sandbox({ DB_HOST: null }), /DB_HOST/],
    ['destination non HTTPS', sandbox({}, { DST_ENDPOINT: 'http://s3.gra.io.cloud.ovh.net' }), /https/],
    ['destination absente', sandbox({}, { DST_BUCKET: null }), /DST_BUCKET/],
  ];
  for (const [label, s, msg] of cases) {
    const r = s.run();
    assert.notEqual(r.status, 0, label);
    assert.match(r.stderr, msg, label);
    assert.equal(s.docker(), '', `${label} : docker lancé`);
    assert.equal(s.rclone(), '', `${label} : rclone lancé`);
  }
  const unknown = sandbox().run(['--nimporte']);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /option inconnue/);
});

test('rôle postgres : avertissement (préférer lrp_backup), la sauvegarde continue', () => {
  const s = sandbox({ DB_USER: 'postgres.projetref' });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Préférez le rôle lecture seule lrp_backup/);
});

test('verrou : une sauvegarde déjà en cours bloque la suivante', () => {
  const s = sandbox();
  fs.mkdirSync(path.join(s.state, 'db-lock'), { recursive: true });
  const r = s.run();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /déjà en cours/);
  assert.equal(s.docker(), '');
  assert.deepEqual(fs.readdirSync(s.state).filter((f) => f.startsWith('work.')), []);
});

test('--check : rôle, nombre de tables, destination ; rien n\'est envoyé', () => {
  const s = sandbox();
  const r = s.run(['--check']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rôle : lrp_backup, superutilisateur : f, tables dans public : 12/);
  assert.match(s.docker(), /psql\t--host/);
  assert.match(s.rclone(), /^lsf\t--max-depth\t1\tDST:lrp-backup\/database-backups/m);
  assert.deepEqual(s.remoteFiles(), []);
  assert.equal(s.curl(), '');

  const sup = sandbox();
  assert.match(sup.run(['--check'], { FAKE_PSQL_OUT: 'postgres t 12' }).stderr, /superutilisateur/);

  const empty = sandbox();
  const r2 = empty.run(['--check'], { FAKE_PSQL_OUT: 'lrp_backup f 0' });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /aucune table/);
});

test('--status', () => {
  const s = sandbox();
  assert.match(s.run(['--status']).stdout, /dernier success : jamais/);
  s.run();
  assert.match(s.run(['--status']).stdout, /dernier success : \d{4}-\d{2}-\d{2}T\S+ ok lrp-db-/);
});
