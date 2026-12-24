import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('scripts/session-mail.sh');

test('session mail: each message arrives once, from any branch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-'));
  try {
    const env = { ...process.env, SESSION_MAIL_EVERY: '1' };
    for (const who of ['AUTHOR', 'COMMITTER']) { env[`GIT_${who}_NAME`] = 'T'; env[`GIT_${who}_EMAIL`] = 't@example.com'; }
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
    const mail = (cwd, ...a) => spawnSync('sh', [script, ...a], { cwd, env, encoding: 'utf8' });
    git(dir, 'init', '-q', '--bare', '-b', 'main', 'hub');
    git(dir, 'clone', '-q', 'hub', 'cloud');
    const cloud = join(dir, 'cloud'), mini = join(dir, 'mini');
    git(cloud, 'config', 'commit.gpgsign', 'false');
    git(cloud, 'checkout', '-q', '-B', 'main');
    git(cloud, 'commit', '-q', '--allow-empty', '-m', 'start');
    git(cloud, 'push', '-q', 'origin', 'main');
    git(dir, 'clone', '-q', 'hub', 'mini');

    assert.match(mail(mini, 'watch', '0').stdout, /^No messages/);
    assert.equal(mail(cloud, 'send', 'x').status, 1, 'refuses to send from main');

    git(cloud, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(cloud, 'half-done'), 'x');
    git(cloud, 'add', 'half-done');
    const sent = mail(cloud, 'send', 'done: "3 of 3" $HOME `ok`\nsecond line');
    assert.equal(sent.status, 0, sent.stderr);
    assert.equal(git(cloud, 'show', '--name-only', '--format=').trim(), '', 'staged work stays out of the message');
    mail(cloud, 'send', 'another');

    const lines = mail(mini, 'watch', '0').stdout.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^\[work \S+Z\] done: "3 of 3" \$HOME `ok` second line$/);
    assert.match(lines[1], /another$/);
    assert.match(mail(mini, 'watch', '0').stdout, /^No messages/, 'not shown twice');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
