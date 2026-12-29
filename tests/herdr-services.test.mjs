import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

// Load the extension with Pi's own TypeBox resolver. Never execute real shell commands.
const agentDir = join(homedir(), '.pi/agent');
const install = join(agentDir, 'install');
const sdk = await import('@earendil-works/pi-coding-agent').catch(() => {
  const version = readFileSync(join(install, 'current-version'), 'utf8').trim();
  return import(join(install, 'releases', version, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js'));
});
const extension = resolve('src/index.ts');
process.env.PI_HERDR_SERVICES = '1';
process.env.HC_TERMINAL_ID = 'ttest';
const loader = new sdk.DefaultResourceLoader({
  cwd: process.cwd(), agentDir, settingsManager: sdk.SettingsManager.inMemory(),
  noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true,
  additionalExtensionPaths: [extension],
});
await loader.reload();
const { extensions, errors } = loader.getExtensions();
assert.deepEqual(errors, []);
const ext = extensions.find(e => e.path === extension);
const guard = ext.handlers.get('tool_call')[0];
const blocked = command => guard({ toolName: 'bash', input: { command } })?.block;

test('loads the full package with eight services only when enabled locally', async () => {
  assert.equal(ext.tools.size, 8);
  try {
    for (const [id, enabled] of [['remote:t99','1'], ['t4x','0']]) {
      process.env.PI_HERDR_SERVICES = enabled;
      process.env.HC_TERMINAL_ID = id;
      await loader.reload();
      const result = loader.getExtensions();
      assert.deepEqual(result.errors, []);
      const extension = result.extensions[0];
      assert.equal(extension.tools.size, 0);
      assert.equal(extension.handlers.has('tool_call'), false);
      assert.equal(extension.handlers.has('session_start'), id === 't4x');
    }
  } finally {
    process.env.HC_TERMINAL_ID = 'ttest';
    process.env.PI_HERDR_SERVICES = '1';
  }
});

test('guard blocks direct, chained, nested and background launches', () => {
  for (const command of [
    'npm run dev', 'cd web && PORT=8000 pnpm dev', 'yarn start', 'bun run dev',
    'docker compose -f dev.yml up -d', 'docker-compose up', 'docker run -d redis',
    'python3 -m http.server', 'uv run uvicorn main:app', 'npx vite', 'node server.js',
    'bash -lc "npm run dev"', 'nohup ./custom', 'custom >out 2>&1 &', 'tail -f file',
    'make serve', 'npm test --watch', 'herdr-app do pane.split --direction down',
  ]) assert.equal(blocked(command), true, command);
});

test('Pi tabs stay in Bash without exempting services', () => {
  const tab = "herdr-app do tab.new";
  const pi = tab + ` --name 'Historical backfill' --space sp1 --folder /tmp --argv '["pi"]' --task 'check; npm run dev'`;
  assert.equal(blocked('herdr-app ls; ' + pi), undefined);
  assert.equal(blocked(tab + ` '{"argv":["/usr/bin/pi"],"task":"check"}'`), undefined);
  for (const cmd of [
    tab + ` --argv '["npm","run","dev"]'`, tab + ` '{"argv":["vite"]}'`,
    tab + ' --argv invalid', tab + ` --task '--argv' --argv '["vite"]'`,
    pi + ' && npm run dev', pi + ' &', 'herdr-app do terminal.start',
  ]) assert.equal(blocked(cmd), true, cmd);
});

test('maintenance stays in Bash and redirects identify only the foreground job', () => {
  const reason = command => guard({ toolName: 'bash', input: { command } })?.reason;
  for (const cmd of [
    'set -e; python3 scripts/pi-herdr.py release.tgz && node "$base/bin/setup.mjs" check',
    'node bin/setup.mjs install --services', 'node bin/setup.mjs uninstall',
  ]) assert.equal(reason(cmd), undefined, cmd);
  for (const cmd of [
    'echo ready && python3 scripts/example.py --key private-value; echo done',
    'bash -ec "echo ready; python3 scripts/example.py"',
    'if ! python3 scripts/example.py; then echo failed; fi',
  ]) {
    const message = reason(cmd);
    assert.match(message, /python3 scripts\/example\.py/);
    assert.match(message, /service_run/);
    assert.match(message, /separately/);
    assert.doesNotMatch(message, /private-value|echo ready/);
  }
  assert.match(reason('node bin/setup.mjs install --watch'), /service_/);
  assert.match(reason('node bin/setup.mjs check && npm run dev'), /service_start/);
  assert.match(reason('python3 scripts/pi-herdr.py && rq worker'), /service_start/);
  assert.match(reason('node task.js && npm test --watch'), /service_start/);
  assert.match(reason('bash -ec "node task.js &"'), /service_start/);
});

test('package exec keeps the child command separate from package scripts', () => {
  const reason = command => guard({ toolName: 'bash', input: { command } })?.reason;
  const prefix = 'pnpm --dir apps/worker exec';
  const focused = `${prefix} vitest run tests/catalog-page.test.ts tests/collectors/bounded.test.ts tests/collectors/cycle.test.ts tests/collectors/plan.test.ts 2>&1 | tail -35`;
  for (const command of [focused, 'npm exec -- vitest run test.ts', 'pnpm -C web exec vitest run --coverage'])
    assert.equal(reason(command), undefined, command);
  for (const command of [`${prefix} vitest --watch`, `${prefix} vite`, `${focused} && pnpm dev`, `${prefix} vitest run a.ts &`])
    assert.match(reason(command), /service_start/, command);
  for (const command of ['pnpm --dir apps/worker run mystery', `${prefix} node custom.js`])
    assert.match(reason(command), /service_run/, command);
});

test('ordinary finite work and managed commands stay available', () => {
  for (const command of [
    'npm test', 'npm run build', 'vite build', 'python manage.py migrate', 'docker compose ps',
    'git status 2>&1', 'npm run lint && npm run test', 'echo "npm run dev"', 'rg "a & b"',
    'true # run npm run dev &', 'echo foo; echo foo', 'herdr-service start web -- npm run dev',
    'docker compose up --help', 'python3 -m unittest discover -s tests',
  ]) assert.equal(blocked(command), undefined, command);
});

test('inspect bounded project scripts, chained recipes and explicit custom commands without executing them', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'service-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.pi'));
  writeFileSync(join(cwd, '.pi/services.json'), JSON.stringify({
    persistent: [['python', 'manage.py', 'custom'], ['workspace-tool', 'up']], finite: [['./oneoff']],
  }));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: {
    local: 'make local', mystery: 'node task.js', cycle: 'npm run cycle',
  }}));
  writeFileSync(join(cwd, 'Makefile'), 'local: target\ntarget:\n\t@./boot.sh\n');
  writeFileSync(join(cwd, 'justfile'), 'custom:\n    npm run local\n');
  writeFileSync(join(cwd, 'boot.sh'), '#!/bin/sh\nexec uvicorn project:app\n');
  const reason = command => guard({ toolName: 'bash', input: { command } }, { cwd })?.reason;
  for (const cmd of ['npm run local', 'make local', 'just custom', 'sh boot.sh', 'python manage.py custom', 'workspace-tool up', 'bash -lc "npm run local"'])
    assert.match(reason(cmd), /service_start/, cmd);
  for (const cmd of ['npm run mystery', 'node task.js', 'npm run cycle', './opaque'])
    assert.match(reason(cmd), /service_run/, cmd);
  assert.equal(reason('./oneoff'), undefined);
  assert.equal(reason('make test'), undefined);
});

test('silent workers use the manager and dynamic jobs are observed rather than replayed', () => {
  const reason = command => guard({ toolName: 'bash', input: { command } })?.reason;
  for (const cmd of ['rq worker', 'python -m celery -A proj worker', 'php artisan queue:work'])
    assert.match(reason(cmd), /service_start/, cmd);
  for (const cmd of ['python -u tasks.py', 'python -m app.worker', 'node -e "setInterval(work, 50)"',
                     'python3 -c "while True: tick()"'])
    assert.match(reason(cmd), /service_run/, cmd);
  for (const cmd of ['rq worker --burst', 'php artisan queue:work --once', 'node -e "console.log(42)"'])
    assert.equal(reason(cmd), undefined, cmd);
});

test('tools preserve the bash gate and safely quote paths and arguments', async () => {
  const start = ext.tools.get('service_start').definition;
  const input = { name: 'web', cwd: "a'b", argv: ['npm', 'run', 'dev', '--', '$(echo test)'] };
  await assert.rejects(start.execute('id', input, undefined, undefined, { tools: [] }), /bash access/);
  const result = await start.execute('id', input, undefined, undefined, {
    tools: [{ name: 'bash' }],
    async executeTool(name, { command }) {
      assert.equal(name, 'bash');
      assert.ok(command.includes(resolve('bin/herdr-service')), command);
      assert.ok(command.startsWith("cd -- 'a'\\''b' && "));
      assert.ok(command.endsWith("'start' 'web' '--' 'npm' 'run' 'dev' '--' '$(echo test)'"));
      assert.equal(blocked(command), undefined);
      return { isError: true, result: { content: [], details: {} } };
    },
  });
  assert.equal(result.isError, true);
});
