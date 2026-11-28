import { createHmac } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.cwd(), 'deploy/ovh/monitor-worker.sh');
const WEBHOOK = 'https://hooks.example.test/SECRET_TOKEN_XYZ';
const BEAT = 'case-test-hermes: completed, 0 proposition(s)\n';

/** Faux `docker` et faux `curl` : les sorties viennent de variables d'environnement, les appels sont enregistrés. */
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-monitor-test-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/usr/bin/env bash
case "$1" in
  inspect) [ "$FAKE_INSPECT" = "MISSING" ] && exit 1; echo "$FAKE_INSPECT" ;;
  logs) cat "$FAKE_LOGS_FILE" ;;
esac
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'curl'),
    `#!/usr/bin/env bash
printf '%s\\t' "$@" >> "$FAKE_CURL_LOG"; printf '\\n' >> "$FAKE_CURL_LOG"
[ "$FAKE_CURL_FAIL" = "1" ] && exit 22
exit 0
`,
    { mode: 0o755 }
  );
  const logsFile = path.join(dir, 'logs.txt');
  const curlLog = path.join(dir, 'curl.log');
  fs.writeFileSync(logsFile, BEAT);
  fs.writeFileSync(curlLog, '');

  const run = (args: string[] = [], env: Record<string, string> = {}, inspect = 'running false 0') =>
    spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: dir,
        DOCKER_BIN: path.join(bin, 'docker'),
        CURL_BIN: path.join(bin, 'curl'),
        HERMES_MONITOR_CONFIG: path.join(dir, 'absent.env'),
        HERMES_MONITOR_STATE_DIR: path.join(dir, 'state'),
        ALERT_WEBHOOK_URL: WEBHOOK,
        HERMES_HOST_LABEL: 'vps-test',
        FAKE_INSPECT: inspect,
        FAKE_LOGS_FILE: logsFile,
        FAKE_CURL_LOG: curlLog,
        ...env,
      },
    });
  const calls = () =>
    fs
      .readFileSync(curlLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t').filter((x) => x !== ''));
  const payloads = () =>
    calls()
      .map((args) => args[args.indexOf('-d') + 1])
      .filter((p) => p && p.startsWith('{'))
      .map((p) => JSON.parse(p) as { content: string; text: string });
  const state = () => fs.readFileSync(path.join(dir, 'state', 'state'), 'utf8');
  return { dir, run, calls, payloads, state, setLogs: (s: string) => fs.writeFileSync(logsFile, s), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('worker en bonne santé : code 0, aucune alerte, état OK', () => {
  const s = sandbox();
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(s.calls(), []);
    assert.match(s.state(), /LAST_STATUS='OK'/);
  } finally {
    s.cleanup();
  }
});

test('conteneur arrêté : une alerte, pas de répétition tant que rien ne change, puis message de rétablissement', () => {
  const s = sandbox();
  try {
    assert.equal(s.run([], {}, 'exited false 0').status, 1);
    assert.equal(s.payloads().length, 1);
    assert.match(s.payloads()[0].content, /Hermes : PROBLÈME/);
    assert.match(s.payloads()[0].content, /« exited » au lieu de « running »/);
    assert.match(s.payloads()[0].content, /Hôte : vps-test/);
    assert.deepEqual(s.payloads()[0].content, s.payloads()[0].text, 'même texte pour Discord (content) et Slack (text)');

    assert.equal(s.run([], {}, 'exited false 0').status, 1);
    assert.equal(s.payloads().length, 1, 'pas de nouvelle alerte identique');
    assert.match(s.state(), /LAST_STATUS='PROBLEM'/);

    assert.equal(s.run().status, 0);
    assert.equal(s.payloads().length, 2);
    assert.match(s.payloads()[1].content, /Hermes : rétabli/);
    assert.equal(s.run().status, 0);
    assert.equal(s.payloads().length, 2, 'plus rien une fois rétabli');
  } finally {
    s.cleanup();
  }
});

test('rappel périodique tant que le problème dure, et nouvelle alerte si la nature du problème change', () => {
  const s = sandbox();
  try {
    s.run([], { HERMES_REMINDER_MIN: '0' }, 'exited false 0');
    s.run([], { HERMES_REMINDER_MIN: '0' }, 'exited false 0');
    assert.equal(s.payloads().length, 2);
    assert.match(s.payloads()[1].content, /PROBLÈME persistant/);

    const t = sandbox();
    try {
      t.run([], {}, 'exited false 0');
      t.run([], {}, 'MISSING');
      assert.equal(t.payloads().length, 2, 'problème différent : nouvelle alerte');
      assert.match(t.payloads()[1].content, /introuvable/);
    } finally {
      t.cleanup();
    }
  } finally {
    s.cleanup();
  }
});

test('aucune passe terminée récemment : alerte ; une seule ligne de signal de vie suffit', () => {
  const s = sandbox();
  try {
    s.setLogs('');
    assert.equal(s.run().status, 1);
    assert.match(s.payloads()[0].content, /aucune passe terminée depuis 15 minutes/);
    s.setLogs('Passe Hermes terminée : 3 dossier(s), 0 proposition(s) créée(s).\n');
    assert.equal(s.run().status, 0);
    s.setLogs('Hermes désactivé (HERMES_ENABLED absent/false ou kill switch actif). Rien à faire.\n');
    assert.equal(s.run().status, 0, 'worker désactivé volontairement : en vie');
  } finally {
    s.cleanup();
  }
});

test('erreurs de passe : seuil, catégorie probable, et jamais d’extrait de journal dans l’alerte', () => {
  const s = sandbox();
  try {
    const line = 'Passage Hermes échoué : permission denied for table cases (hôte secret-host.example.test)\n';
    s.setLogs(BEAT + line);
    assert.equal(s.run().status, 0, 'une seule erreur : sous le seuil');
    s.setLogs(BEAT + line + line);
    assert.equal(s.run().status, 1);
    const text = s.payloads()[0].content;
    assert.match(text, /2 passes en erreur sur les 15 dernières minutes \(droits PostgreSQL/);
    assert.equal(text.includes('secret-host.example.test'), false, 'aucun extrait de journal ni nom d’hôte de la base');
    assert.equal(text.includes('cases'), false);
  } finally {
    s.cleanup();
  }
});

test('redémarrages : une alerte quand le compteur augmente, rétabli ensuite', () => {
  const s = sandbox();
  try {
    assert.equal(s.run([], {}, 'running false 0').status, 0);
    assert.equal(s.run([], {}, 'running false 3').status, 1);
    assert.match(s.payloads()[0].content, /a redémarré 3 fois/);
    assert.equal(s.run([], {}, 'running false 3').status, 0, 'compteur stable : rétabli');
    assert.match(s.payloads()[1].content, /rétabli/);
    assert.equal(s.run([], {}, 'running true 3').status, 1);
    assert.match(s.payloads()[2].content, /redémarre en boucle/);
  } finally {
    s.cleanup();
  }
});

test('l’URL du webhook n’apparaît jamais dans la sortie du script, même en échec d’envoi', () => {
  const s = sandbox();
  try {
    const r = s.run([], { FAKE_CURL_FAIL: '1' }, 'exited false 0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /l'alerte n'a pas pu être envoyée/);
    assert.equal((r.stdout + r.stderr).includes('SECRET_TOKEN_XYZ'), false);
    assert.equal(s.run(['--dry-run'], {}, 'exited false 0').stdout.includes('SECRET_TOKEN_XYZ'), false);
  } finally {
    s.cleanup();
  }
});

test('échec d’envoi : l’état n’est pas mis à jour, nouvel essai à la vérification suivante', () => {
  const s = sandbox();
  try {
    s.run([], { FAKE_CURL_FAIL: '1' }, 'exited false 0');
    assert.equal(s.calls().length, 1);
    s.run([], { FAKE_CURL_FAIL: '0' }, 'exited false 0');
    assert.equal(s.calls().length, 2, 'réessai');
    s.run([], {}, 'exited false 0');
    assert.equal(s.calls().length, 2, 'puis dédoublonné');
  } finally {
    s.cleanup();
  }
});

test('charge utile JSON valide même avec guillemets et antislash dans le nom de l’hôte', () => {
  const s = sandbox();
  try {
    s.run([], { HERMES_HOST_LABEL: 'vps "ovh" \\ test' }, 'exited false 0');
    const [p] = s.payloads();
    assert.match(p.content, /Hôte : vps "ovh" \\ test/);
    assert.ok(p.content.includes('\n'), 'sauts de ligne conservés');
  } finally {
    s.cleanup();
  }
});

test('--test envoie un message de test ; --status n’envoie rien et reflète l’état ; --dry-run affiche sans envoyer', () => {
  const s = sandbox();
  try {
    assert.equal(s.run(['--test']).status, 0);
    assert.match(s.payloads()[0].content, /message de test/);
    const before = s.calls().length;
    const ok = s.run(['--status']);
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /OK : aucun problème détecté/);
    const bad = s.run(['--status'], {}, 'exited false 0');
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /PROBLÈME : le conteneur est à l'état « exited »/);
    const dry = s.run(['--dry-run'], {}, 'exited false 0');
    assert.match(dry.stdout, /Hermes : PROBLÈME/);
    assert.equal(s.calls().length, before, '--status et --dry-run n’appellent jamais curl');
  } finally {
    s.cleanup();
  }
});

test('signal de vie externe : appelé à chaque vérification réussie, jamais en cas de problème', () => {
  const s = sandbox();
  try {
    const hb = 'https://hc.example.test/uuid-1234';
    s.run([], { HEARTBEAT_URL: hb });
    assert.deepEqual(s.calls().map((c) => c[c.length - 1]), [hb]);
    s.run([], { HEARTBEAT_URL: hb }, 'exited false 0');
    assert.equal(s.calls().filter((c) => c.includes(hb)).length, 1, 'pas de signal de vie quand le worker est en panne');
  } finally {
    s.cleanup();
  }
});

test('configuration : sans canal d’alerte code 2 avec message clair ; option inconnue code 2', () => {
  const s = sandbox();
  try {
    const none = s.run([], { ALERT_WEBHOOK_URL: '' });
    assert.equal(none.status, 2);
    assert.match(none.stderr, /aucun canal d'alerte/);
    assert.equal(s.run(['--nimporte']).status, 2);
    // Un fichier de configuration est lu s'il existe.
    fs.writeFileSync(path.join(s.dir, 'hermes.env'), `ALERT_WEBHOOK_URL='${WEBHOOK}'\nHERMES_HOST_LABEL='depuis-fichier'\n`, { mode: 0o600 });
    assert.equal(s.run([], { ALERT_WEBHOOK_URL: '', HERMES_HOST_LABEL: '', HERMES_MONITOR_CONFIG: path.join(s.dir, 'hermes.env') }, 'exited false 0').status, 1);
    assert.match(s.payloads()[0].content, /Hôte : depuis-fichier/);
  } finally {
    s.cleanup();
  }
});

test('Timon : corps JSON signé HMAC-SHA256, secret jamais en argument ni en sortie, secret obligatoire', () => {
  const s = sandbox();
  try {
    const SECRET = 'timon-test-secret-abc';
    const URL_T = 'http://127.0.0.1:3100/api/triggers/hooks/alerte-test';
    const env = { ALERT_WEBHOOK_URL: '', TIMON_WEBHOOK_URL: URL_T, TIMON_WEBHOOK_SECRET: SECRET };
    const r = s.run([], env, 'exited false 0');
    assert.equal(r.status, 1);
    const call = s.calls()[0];
    const body = call[call.indexOf('--data-binary') + 1];
    const header = call[call.indexOf('-H', call.indexOf('Content-Type: application/json')) + 1];
    const sigHeader = call.filter((a) => a.startsWith('X-Timon-Signature: '))[0];
    const ts = call.filter((a) => a.startsWith('X-Timon-Timestamp: '))[0].split(': ')[1];
    assert.ok(Math.abs(Number(ts) - Date.now() / 1000) < 60, 'timestamp courant en secondes');
    const expected = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
    assert.equal(sigHeader, `X-Timon-Signature: ${expected}`);
    assert.equal(call.includes(URL_T), true);
    assert.equal(JSON.parse(body).host, 'vps-test');
    assert.equal(call.join(' ').includes(SECRET), false, 'secret absent des arguments de curl');
    assert.equal((r.stdout + r.stderr).includes(SECRET), false);

    const custom = s.run(['--test'], { ...env, TIMON_SIGNATURE_HEADER: 'X-Sig', TIMON_SIGNATURE_PREFIX: 'sha256=' });
    assert.equal(custom.status, 0);
    const c2 = s.calls()[1];
    const b2 = c2[c2.indexOf('--data-binary') + 1];
    const t2 = c2.filter((a) => a.startsWith('X-Timon-Timestamp: '))[0].split(': ')[1];
    assert.ok(c2.includes(`X-Sig: sha256=${createHmac('sha256', SECRET).update(`${t2}.${b2}`).digest('hex')}`));

    const bf = s.run(['--test'], { ...env, TIMON_SIGNED_ORDER: 'body_first', TIMON_SIGNED_SEPARATOR: '' });
    assert.equal(bf.status, 0);
    const c3 = s.calls()[2];
    const b3 = c3[c3.indexOf('--data-binary') + 1];
    const t3 = c3.filter((a) => a.startsWith('X-Timon-Timestamp: '))[0].split(': ')[1];
    assert.ok(c3.includes(`X-Timon-Signature: ${createHmac('sha256', SECRET).update(`${b3}${t3}`).digest('hex')}`));

    const noSecret = s.run([], { ...env, TIMON_WEBHOOK_SECRET: '' }, 'exited false 0');
    assert.equal(noSecret.status, 2);
    assert.match(noSecret.stderr, /TIMON_WEBHOOK_SECRET/);
  } finally {
    s.cleanup();
  }
});
