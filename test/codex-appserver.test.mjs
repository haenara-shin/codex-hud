import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('Codex HUD hides every rate-limit child process on Windows', async (t) => {
  const config = mkdtempSync(join(tmpdir(), 'codex-hud-window-hide-'));
  const oldConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(() => {
    if (oldConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = oldConfig;
    rmSync(config, { recursive: true, force: true });
  });

  const launches = [];
  const makeChild = (kind, options) => {
    launches.push({ kind, windowsHide: options.windowsHide === true });
    const child = new EventEmitter();
    child.unref = () => {};
    child.kill = () => { child.stdin?.end(); child.stdout?.end(); };
    if (kind === 'app-server') {
      child.stdout = new PassThrough();
      child.stdin = new PassThrough();
      child.stdin.on('data', (chunk) => {
        for (const line of chunk.toString().split('\n').filter(Boolean)) {
          const request = JSON.parse(line);
          if (request.method === 'account/rateLimits/read') {
            child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { rateLimits: { primary: { usedPercent: 25 } } } }) + '\n');
          }
        }
      });
    }
    return child;
  };

  t.mock.method(cp, 'spawnSync', (command, args, options = {}) => {
    assert.equal(command, 'codex');
    assert.deepEqual(args, ['--version']);
    launches.push({ kind: 'version', windowsHide: options.windowsHide === true });
    return { status: 0, stdout: 'codex test', stderr: '', error: undefined };
  });
  t.mock.method(cp, 'spawn', (command, args, options = {}) => {
    if (command === process.execPath && args[1] === 'refresh-ratelimits') return makeChild('refresh-ratelimits', options);
    assert.equal(command, 'codex');
    assert.deepEqual(args, ['app-server']);
    return makeChild('app-server', options);
  });
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();

  const { readAppServerTelemetry, fetchRateLimitStdout } = await import('../dist/codex-appserver.js');
  assert.equal(readAppServerTelemetry(), null); // triggers the detached refresh child
  const response = await fetchRateLimitStdout();
  assert.equal(JSON.parse(response).result.rateLimits.primary.usedPercent, 25);
  assert.deepEqual(launches, [
    { kind: 'refresh-ratelimits', windowsHide: true },
    { kind: 'version', windowsHide: true },
    { kind: 'app-server', windowsHide: true },
  ]);
});
