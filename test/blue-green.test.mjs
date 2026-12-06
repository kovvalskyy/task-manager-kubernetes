import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));

async function waitForVariant(baseUrl, expected) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        const { variant, database } = await response.json();
        if (variant === expected && database === 'connected') return;
      } else {
        await response.body?.cancel();
      }
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
    }
    await delay(500);
  }
  throw new Error(`The ${expected} backend did not become ready through Traefik`);
}

test('switches blue → green → blue and preserves tasks across deployments', { timeout: 600_000 }, async (t) => {
  const cluster = `task-test-${randomUUID().slice(0, 8)}`;
  const directory = await mkdtemp(path.join(tmpdir(), 'task-manager-test-'));
  const env = {
    ...process.env,
    KUBECONFIG: path.join(directory, 'kubeconfig.yaml'),
    HELM_CONFIG_HOME: path.join(directory, 'helm-config'),
    HELM_CACHE_HOME: path.join(directory, 'helm-cache'),
    HELM_DATA_HOME: path.join(directory, 'helm-data')
  };
  const images = {
    blue: `${cluster}-backend:blue`,
    green: `${cluster}-backend:green`,
    frontend: `${cluster}-frontend:test`
  };
  const builtImages = [];
  let starting = false;
  let forward;
  let forwardExited;

  function run(binary, args, timeout = 60_000) {
    return exec(binary, args, { cwd: root, env, timeout, maxBuffer: 8 * 1024 * 1024 });
  }
  function kubectl(...args) {
    return run('kubectl', args, 125_000);
  }
  function ready(deployment) {
    return kubectl('rollout', 'status', `deployment/${deployment}`, '--timeout=120s');
  }
  async function deploy(file, name, image) {
    const { stdout } = await kubectl('set', 'image', '-f', file, `${name}=${image}`, '--local', '-o', 'yaml');
    const manifest = path.join(directory, path.basename(file));
    await writeFile(manifest, stdout);
    await kubectl('apply', '-f', manifest);
  }
  t.after(async () => {
    try {
      if (forward) {
        forward.kill();
        await forwardExited;
      }
    } finally {
      try {
        if (starting) await run('kind', ['delete', 'cluster', '--name', cluster], 90_000);
      } finally {
        try {
          if (builtImages.length) await run('docker', ['image', 'rm', '--no-prune', ...builtImages]);
        } finally {
          await rm(directory, { recursive: true, force: true, maxRetries: 3 });
        }
      }
    }
  }, { timeout: 150_000 });

  for (const [component, image] of Object.entries(images)) {
    const args = ['build', '--tag', image];
    if (component !== 'frontend') args.push('--build-arg', `APP_VARIANT=${component}`);
    args.push(component === 'frontend' ? 'app/frontend' : 'app/backend');
    await run('docker', args, 120_000);
    builtImages.push(image);
  }

  starting = true;
  await run('kind', [
    'create', 'cluster', '--name', cluster, '--image', 'kindest/node:v1.35.0',
    '--wait', '120s', '--kubeconfig', env.KUBECONFIG
  ], 180_000);
  await run('kind', ['load', 'docker-image', ...builtImages, '--name', cluster], 120_000);
  await run('helm', [
    'upgrade', '--install', 'traefik', 'traefik', '--repo', 'https://traefik.github.io/charts',
    '--version', '43.1.0', '--namespace', 'traefik', '--create-namespace',
    '--set', 'service.spec.type=ClusterIP', '--set', 'providers.kubernetesCRD.enabled=true',
    '--wait', '--timeout', '120s'
  ], 140_000);

  const secret = path.join(directory, 'postgres-secret.json');
  await writeFile(secret, JSON.stringify({
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'postgres-secret' },
    stringData: { POSTGRES_PASSWORD: randomUUID() }
  }));
  await kubectl('apply', '-f', secret, '-f', 'k8s/postgres/configmap.yaml', '-f', 'k8s/postgres/pvc.yaml',
    '-f', 'k8s/postgres/service.yaml', '-f', 'k8s/postgres/deployment.yaml');
  await ready('postgres');

  await deploy('k8s/backend/deployment.yaml', 'backend', images.blue);
  await deploy('k8s/backend/deployment-green.yaml', 'backend', images.green);
  await deploy('k8s/frontend/deployment.yaml', 'frontend', images.frontend);
  await kubectl('apply', '-f', 'k8s/backend/service.yaml', '-f', 'k8s/frontend/service.yaml', '-f', 'k8s/ingress/traefik.yaml');
  await Promise.all(['backend-blue', 'backend-green', 'frontend'].map(ready));

  forward = spawn('kubectl', ['-n', 'traefik', 'port-forward', 'service/traefik', ':80', '--address', '127.0.0.1'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe']
  });
  forwardExited = once(forward, 'close');
  let stdout = '';
  let stderr = '';
  forward.stderr.on('data', (data) => { stderr += data; });
  const listening = new Promise((resolve) => {
    forward.stdout.on('data', (data) => {
      stdout += data;
      const match = stdout.match(/Forwarding from 127\.0\.0\.1:(\d+) -> 80/);
      if (match) resolve(match[1]);
    });
  });
  const port = await Promise.race([
    listening,
    forwardExited.then(([code]) => { throw new Error(`Port forwarding exited with ${code}: ${stderr.trim()}`); }),
    delay(20_000, undefined, { ref: false }).then(() => { throw new Error('Port forwarding did not become ready'); })
  ]);
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForVariant(baseUrl, 'blue');

  const send = (resource, method = 'GET', body) => fetch(`${baseUrl}/api/tasks${resource}`, {
    method,
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
    signal: AbortSignal.timeout(5000)
  });
  const title = 'Shared task for blue/green integration test';
  const created = await send('', 'POST', { title, priority: 'high' });
  assert.equal(created.status, 201);
  const task = await created.json();

  await kubectl('set', 'selector', 'service/backend-service', 'app=backend,version=green');
  await waitForVariant(baseUrl, 'green');
  const greenTasks = await send('');
  assert.equal(greenTasks.status, 200);
  assert.ok((await greenTasks.json()).some(({ id, title: savedTitle }) => id === task.id && savedTitle === title));
  const updated = await send(`/${task.id}`, 'PATCH', { done: true });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).done, true);

  await kubectl('set', 'selector', 'service/backend-service', 'app=backend,version=blue');
  await waitForVariant(baseUrl, 'blue');
  const blueTasks = await send('');
  assert.equal(blueTasks.status, 200);
  const saved = (await blueTasks.json()).find(({ id }) => id === task.id);
  assert.deepEqual(saved, { id: task.id, title, done: true, priority: 'high' });
});
