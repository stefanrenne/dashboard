import crypto from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createApp, versionUrl, readVersion } from '../src/app.js';
import { watchConfig } from '../src/config/watch.js';
import { execFileSync } from 'node:child_process';
import { tmpDir, serve, silentLog, writeWidget, COLLECTION_WIDGETS } from './helpers.mjs';
import { readLock } from '../src/plugins/installer.js';
import { hashPassword } from '../src/actionauth.js';

const SECRET = 'super-secret-api-key-123';

async function startApp(files, env = {}, options = {}) {
  const configDir = tmpDir('hd-app-');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(configDir, name)), { recursive: true });
    fs.writeFileSync(path.join(configDir, name), text);
  }
  const app = await createApp({ configDir, env, log: silentLog, defaultPlugins: [], dockerSocket: null, builtinDir: COLLECTION_WIDGETS, releasesUrl: null, ...options });
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app, configDir, base,
    get: (p, init) => fetch(base + p, init),
    json: (p) => fetch(base + p).then((r) => r.json()),
    close: () => { app.close(); return new Promise((r) => server.close(r)); },
  };
}

test('secrets from variables and secret options never reach /api/layout', async () => {
  const upstream = await serve((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${SECRET}`);
    res.end(JSON.stringify({ count: 7 }));
  });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${path.resolve('examples/widget-template')}\n`,
    'services.yaml': `
- Apps:
    - Counter:
        href: http://counter.lan
        widget:
          type: example-counter
          url: ${upstream.url}/
          key: "{{DASHBOARD_VAR_COUNTER_KEY}}"
    - Api:
        widget:
          type: custom-api
          url: ${upstream.url}/
          headers: { authorization: "Bearer {{DASHBOARD_VAR_COUNTER_KEY}}" }
          mappings: [{ field: count, label: Count }]
`,
  }, { DASHBOARD_VAR_COUNTER_KEY: SECRET });
  try {
    const raw = await t.get('/api/layout').then((r) => r.text());
    assert.equal(raw.includes(SECRET), false, 'secret leaked into the layout');
    const layout = JSON.parse(raw);
    assert.deepEqual(layout.messages.errors, []);
    const [counter, api] = layout.groups[0].services;
    assert.deepEqual(Object.keys(counter.widgets[0].options).sort(), ['field', 'max', 'url']);
    assert.equal(layout.widgetTypes['example-counter'].source, path.resolve('examples/widget-template'));
    const data = await t.json(`/api/widgets/${counter.widgets[0].instanceId}`);
    assert.equal(data.ok, true);
    assert.equal(data.data.value, 7);
    assert.deepEqual(data.data.attributes, { value: 7, full: false }, 'the template publishes its attributes');
    const apiData = await t.json(`/api/widgets/${api.widgets[0].instanceId}`);
    assert.deepEqual(apiData.data.blocks, [{ label: 'Count', value: 7 }]);
  } finally {
    await t.close();
    await upstream.close();
  }
});

test('status checks come from siteMonitor, ping and container', async () => {
  const t = await startApp({
    'docker.yaml': 'local:\n  socket: /tmp/none.sock\n  discover: false\n  swarm: true\n',
    'services.yaml': `
- G:
    - A: { siteMonitor: "http://a.lan" }
    - B: { ping: b.lan }
    - C: { container: c }
    - D: { href: "http://d.lan" }
    - E: { siteMonitor: "http://e.lan", container: e }
`,
  });
  try {
    const services = t.app.layout.groups[0].services;
    assert.deepEqual(services.map((s) => s.statuses.map((x) => `${x.kind}:${x.type}`)), [
      ['siteMonitor:http-status'], ['ping:ping'], ['container:docker'], [], ['siteMonitor:http-status', 'container:docker'],
    ]);
    assert.deepEqual(services[2].statuses[0].options, { container: 'c', socket: '/tmp/none.sock', swarm: true });
  } finally {
    await t.close();
  }
});

test('a first load that fails answers 503 with a hint, and the health check still answers', async () => {
  const configDir = path.join(tmpDir('hd-app-'), 'a-file');
  fs.writeFileSync(configDir, 'not a folder'); // the plugins folder cannot be made
  const errors = [];
  const app = await createApp({ configDir, log: { ...silentLog, error: (m) => errors.push(m) }, defaultPlugins: [{ source: 'git+https://example.com/x#v1.0.0' }], dockerSocket: null, releasesUrl: null });
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.match(errors.join('\n'), /reload failed/);
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 503);
    assert.match(await page.text(), /could not load its configuration; see its log/);
    assert.equal((await fetch(`${base}/api/layout`)).status, 503);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  } finally {
    app.close();
    await new Promise((r) => server.close(r));
  }
});

test('without the widgets collection a service field says where its widget comes from', async () => {
  const configDir = tmpDir('hd-app-');
  fs.writeFileSync(path.join(configDir, 'services.yaml'), '- G:\n    - A: { siteMonitor: "http://a.lan" }\n    - B:\n        widget: { type: radarr }\n');
  const app = await createApp({ configDir, log: silentLog, defaultPlugins: [], dockerSocket: null, releasesUrl: null });
  try {
    const messages = app.layout.messages.errors.map((e) => e.message);
    assert.ok(messages.some((m) => /^unknown widget type "http-status": it comes with the widgets collection \(v[\d.]+ or newer\), which is not installed$/.test(m)), messages.join('\n'));
    assert.ok(messages.includes('unknown widget type "radarr"'));
  } finally {
    app.close();
  }
});

test('container: over Docker TLS, the certificates reach the docker widget but never /api/layout', async () => {
  const https = await import('node:https');
  const pem = (f) => fs.readFileSync(path.resolve('tests/fixtures/tls', f), 'utf8');
  const daemon = https.createServer({ key: pem('server.key'), cert: pem('server.crt'), ca: pem('ca.crt'), requestCert: true, rejectUnauthorized: true }, (req, res) => {
    res.end(JSON.stringify(req.url.startsWith('/containers/c/json') ? { State: { Status: 'exited' } } : {}));
  });
  await new Promise((r) => daemon.listen(0, '127.0.0.1', r));
  const t = await startApp({
    'tls/ca.pem': pem('ca.crt'),
    'tls/cert.pem': pem('client.crt'),
    'tls/key.pem': pem('client.key'),
    'docker.yaml': `remote:\n  host: localhost\n  port: ${daemon.address().port}\n  discover: false\n  tls: { caFile: tls/ca.pem, certFile: tls/cert.pem, keyFile: tls/key.pem }\n`,
    'services.yaml': '- G:\n    - C: { container: c }\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).text();
    assert.ok(!layout.includes('PRIVATE KEY') && !layout.includes('CERTIFICATE'), 'no PEM text in the layout');
    const status = t.app.layout.groups[0].services[0].statuses[0];
    const data = await t.json(`/api/widgets/${status.instanceId}`);
    assert.equal(data.ok, true, data.error);
    assert.equal(data.data.statusText, 'exited');
  } finally {
    await t.close();
    daemon.close();
  }
});

test('proxmoxNode and proxmoxVMID: a status from proxmox.yaml per node, its secret never in /api/layout', async () => {
  const t = await startApp({
    'proxmox.yaml': 'pve:\n  url: https://pve.lan:8006\n  token: api@pam!dash\n  secret: pve-secret-value\n',
    'services.yaml': `
- G:
    - VM: { proxmoxNode: pve, proxmoxVMID: 101 }
    - CT: { proxmoxNode: pve, proxmoxVMID: 200, proxmoxType: lxc }
    - Other: { proxmoxNode: pve2, proxmoxVMID: 1 }
    - Widget:
        widget: { type: proxmoxvm, node: pve, vmid: 102 }
`,
  });
  try {
    const [vm, ct, other, widget] = t.app.layout.groups[0].services;
    assert.deepEqual(vm.statuses.map((s) => [s.kind, s.type]), [['proxmox', 'proxmoxvm']]);
    assert.deepEqual(vm.statuses[0].options, { url: 'https://pve.lan:8006', node: 'pve', vmid: '101', type: 'qemu', insecure: true });
    assert.equal(ct.statuses[0].options.type, 'lxc');
    assert.equal(widget.widgets[0].options.url, 'https://pve.lan:8006', 'homepage\'s proxmoxvm widget: the connection from proxmox.yaml');
    assert.equal(other.statuses[0].type, 'proxmoxvm');
    const layout = await (await t.get('/api/layout')).text();
    assert.ok(!layout.includes('pve-secret-value') && !layout.includes('api@pam'), 'token and secret stay on the server');
    assert.ok(t.app.layout.messages.errors.some((e) => /proxmoxNode "pve2" is not in proxmox.yaml/.test(e.message)));
  } finally {
    await t.close();
  }
});

test('kubernetes.yaml mode: default: the kubernetes widget reads the cluster through the kubeconfig', async () => {
  const pem = (f) => fs.readFileSync(path.resolve('tests/fixtures/tls', f), 'utf8');
  const b64 = (f) => Buffer.from(pem(f)).toString('base64');
  const api = await serve((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer kube-token-value');
    if (req.url === '/api/v1/nodes') return res.end(JSON.stringify({ items: [{ metadata: { name: 'n1' }, status: { allocatable: { cpu: '4', memory: '8Gi' }, conditions: [{ type: 'Ready', status: 'True' }] } }] }));
    res.end(JSON.stringify({ items: [{ metadata: { name: 'n1' }, usage: { cpu: '1', memory: '2Gi' } }] }));
  });
  const t = await startApp({
    'kube/config': `current-context: c
clusters: [{ name: c, cluster: { server: "${api.url}", certificate-authority-data: ${b64('ca.crt')} } }]
users: [{ name: u, user: { token: kube-token-value } }]
contexts: [{ name: c, context: { cluster: c, user: u } }]
`,
    'kubernetes.yaml': 'mode: default\nkubeconfig: kube/config\n',
    'widgets.yaml': '- kubernetes:\n    nodes: { show: false }\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).text();
    assert.ok(!layout.includes('kube-token-value') && !layout.includes('CERTIFICATE'), 'the token and CA stay on the server');
    const data = await t.json(`/api/widgets/${t.app.layout.header[0].instanceId}`);
    assert.equal(data.ok, true, data.error);
    assert.deepEqual(data.data.blocks.map((b) => b.value), [25, 25, 1, 1]);
  } finally {
    await t.close();
    await api.close();
  }
});

test('app, namespace and podSelector: a pods status label, as in homepage; external leaves it out', async () => {
  const t = await startApp({
    'services.yaml': `
- G:
    - A: { app: jellyfin, namespace: media }
    - B: { app: matrix, namespace: comms, podSelector: "app.kubernetes.io/instance in (a, b)" }
    - C: { app: outside, external: true }
`,
  });
  try {
    const [a, b, c] = t.app.layout.groups[0].services;
    assert.deepEqual(a.statuses.map((s) => [s.kind, s.type, s.options.app, s.options.namespace]), [['pods', 'kubernetes-pods', 'jellyfin', 'media']]);
    assert.equal(b.statuses[0].options.podSelector, 'app.kubernetes.io/instance in (a, b)');
    assert.deepEqual(c.statuses, []);
  } finally {
    await t.close();
  }
});

test('service_group and service_name pull another service\'s widget options in, on the server only', async () => {
  const dir = tmpDir('hd-refs-');
  writeWidget(dir, { id: 'agenda', name: 'Agenda', version: '1.0.0', apiVersion: 2, options: { integrations: { type: 'list', secret: true } } },
    { 'server.js': 'export default { fetch: (ctx) => ({ blocks: [{ label: "n", value: JSON.stringify(ctx.options.integrations) }] }) };' });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${dir}\n`,
    'services.yaml': `
- Media:
    - Sonarr:
        widget: { type: custom-api, url: "http://sonarr.lan", headers: { x-api-key: "{{DASHBOARD_VAR_SONARR_KEY}}" }, mappings: [] }
- Home:
    - Calendar:
        widget:
          type: agenda
          integrations:
            - { type: custom-api, service_group: Media, service_name: Sonarr, color: teal }
            - { service_group: Media, service_name: Nope }
`,
  }, { DASHBOARD_VAR_SONARR_KEY: 'sonarr-secret-key' });
  try {
    const raw = await t.get('/api/layout').then((r) => r.text());
    assert.equal(raw.includes('sonarr-secret-key'), false);
    const cal = t.app.layout.groups[1].services[0].widgets[0];
    const data = await t.json(`/api/widgets/${cal.instanceId}`);
    const [first] = JSON.parse(data.data.blocks[0].value);
    assert.deepEqual([first.url, first.headers['x-api-key'], first.color, first.service_name], ['http://sonarr.lan', 'sonarr-secret-key', 'teal', 'Sonarr']);
    assert.ok(t.app.layout.messages.errors.some((e) => /no service "Nope" in group "Media"/.test(e.message)));
  } finally {
    await t.close();
  }
});

test('an entry of a services: true list finds its service by type or by service_name alone', async () => {
  const dir = tmpDir('hd-bytype-');
  writeWidget(dir, { id: 'agenda', name: 'Agenda', version: '1.0.0', apiVersion: 2, options: { integrations: { type: 'list', secret: true, services: true }, other: { type: 'list', secret: true } } },
    { 'server.js': 'export default { fetch: (ctx) => ({ blocks: [{ label: "n", value: JSON.stringify([ctx.options.integrations, ctx.options.other]) }] }) };' });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${dir}\n`,
    'services.yaml': `
- Media:
    - Sonarr:
        href: https://sonarr.example.com
        widget: { type: custom-api, url: "http://sonarr.lan", headers: { x-api-key: "{{DASHBOARD_VAR_SONARR_KEY}}" }, mappings: [] }
    - Radarr:
        widget: { type: ping, host: radarr.lan }
    - Radarr 4K:
        widget: { type: ping, host: radarr4k.lan }
- Home:
    - Calendar:
        widget:
          type: agenda
          integrations:
            - { type: custom-api, color: teal }
            - { type: ping }
            - { type: ping, service_name: Radarr 4K }
            - { type: ical, url: "https://example.com/cal.ics" }
            - { type: http-status }
          other:
            - { type: custom-api }
`,
  }, { DASHBOARD_VAR_SONARR_KEY: 'sonarr-secret-key' });
  try {
    const raw = await t.get('/api/layout').then((r) => r.text());
    assert.equal(raw.includes('sonarr-secret-key'), false);
    const cal = t.app.layout.groups[1].services[0].widgets[0];
    const data = await t.json(`/api/widgets/${cal.instanceId}`);
    const [[sonarr, ping, ping4k, ical, none], [other]] = JSON.parse(data.data.blocks[0].value);
    assert.deepEqual([sonarr.url, sonarr.headers['x-api-key'], sonarr.href, sonarr.color], ['http://sonarr.lan', 'sonarr-secret-key', 'https://sonarr.example.com', 'teal']);
    assert.deepEqual(ping, { type: 'ping' }, 'two services have a ping widget');
    assert.equal(ping4k.host, 'radarr4k.lan');
    assert.deepEqual(ical, { type: 'ical', url: 'https://example.com/cal.ics' });
    assert.deepEqual(none, { type: 'http-status' });
    assert.deepEqual(other, { type: 'custom-api' }, 'only a list declared services: true');
    const msgs = t.app.layout.messages.errors.map((e) => e.message).join('\n');
    assert.match(msgs, /several services with a ping widget \(Media › Radarr, Media › Radarr 4K\): add service_name/);
    assert.match(msgs, /no service with a http-status widget on this dashboard/);
  } finally {
    await t.close();
  }
});

test('provider: on an entry of a list option fills the keys it leaves out, on the server only', async () => {
  const dir = tmpDir('hd-item-provider-');
  writeWidget(dir, { id: 'agenda', name: 'Agenda', version: '1.0.0', apiVersion: 2, options: { integrations: { type: 'list', secret: true } } },
    { 'server.js': 'export default { fetch: (ctx) => ({ blocks: [{ label: "n", value: JSON.stringify(ctx.options.integrations) }] }) };' });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${dir}\nproviders:\n  icloud: { username: me@example.com, password: "{{DASHBOARD_VAR_ICLOUD_PASSWORD}}" }\n  token: "{{DASHBOARD_VAR_TOKEN}}"\n`,
    'services.yaml': `
- Home:
    - Calendar:
        widget:
          type: agenda
          integrations:
            - { type: icloud, provider: icloud, username: other@example.com }
            - { type: sonarr, provider: token }
            - { type: icloud, provider: nope }
`,
  }, { DASHBOARD_VAR_ICLOUD_PASSWORD: 'icloud-app-password', DASHBOARD_VAR_TOKEN: 'token-secret' });
  try {
    const raw = await t.get('/api/layout').then((r) => r.text());
    assert.equal(raw.includes('icloud-app-password'), false);
    assert.equal(raw.includes('token-secret'), false);
    const cal = t.app.layout.groups[0].services[0].widgets[0];
    const data = await t.json(`/api/widgets/${cal.instanceId}`);
    const [first, second, third] = JSON.parse(data.data.blocks[0].value);
    assert.deepEqual(first, { type: 'icloud', username: 'other@example.com', password: 'icloud-app-password' });
    assert.deepEqual(second, { type: 'sonarr', key: 'token-secret' });
    assert.deepEqual(third, { type: 'icloud' });
    assert.ok(t.app.layout.messages.errors.some((e) => /provider "nope" is not in settings.yaml providers/.test(e.message)));
  } finally {
    await t.close();
  }
});

test('refreshInterval, fields and hide_errors belong to the dashboard, not the widget', async () => {
  const upstream = await serve((req, res) => res.end(JSON.stringify({ a: 1, b: 2, c: 3 })));
  const t = await startApp({
    'services.yaml': `
- G:
    - S:
        widget:
          type: custom-api
          url: ${upstream.url}/
          refreshInterval: 5000
          hide_errors: true
          fields: [A, C]
          mappings: [{ field: a, label: A }, { field: b, label: B }, { field: c, label: C }]
    - T:
        widget: { type: ping, host: x.lan, refresh: 1ms }
`,
  });
  try {
    const [s, tt] = t.app.layout.groups[0].services;
    assert.equal(s.widgets[0].refreshMs, 5000);
    assert.equal(s.widgets[0].hideErrors, true);
    assert.equal('fields' in s.widgets[0].options, false);
    assert.equal(tt.widgets[0].refreshMs, 1000, 'clamped to the minimum');
    const data = await t.json(`/api/widgets/${s.widgets[0].instanceId}`);
    assert.deepEqual(data.data.blocks.map((b) => b.label), ['A', 'C']);
  } finally {
    await t.close();
    await upstream.close();
  }
});

test('without fields, a widget shows its defaultFields; fields in the entry win', async () => {
  const dir = path.join(tmpDir('hd-df-'), 'df');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'widget.yaml'), 'id: df\nname: DF\nversion: 1.0.0\napiVersion: 2\ndefaultFields: [a, c]\n');
  fs.writeFileSync(path.join(dir, 'server.js'), 'export default { async fetch() { return { blocks: [{ key: "a", label: "A", value: 1 }, { key: "b", label: "B", value: 2 }, { key: "c", label: "C", value: 3 }] } } }');
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${dir}\n`,
    'services.yaml': '- G:\n    - D: { widget: { type: df } }\n    - E: { widget: { type: df, fields: [b] } }\n',
  });
  try {
    const [d, e] = t.app.layout.groups[0].services;
    assert.deepEqual((await t.json(`/api/widgets/${d.widgets[0].instanceId}`)).data.blocks.map((b) => b.key), ['a', 'c']);
    assert.deepEqual((await t.json(`/api/widgets/${e.widgets[0].instanceId}`)).data.blocks.map((b) => b.key), ['b']);
  } finally {
    await t.close();
  }
});

test('secrets from discovered labels stay out of the layout', async () => {
  const configDir = tmpDir('hd-app-');
  fs.writeFileSync(path.join(configDir, 'docker.yaml'), 'local:\n  socket: /tmp/x.sock\n  allowVariables: [HOMEPAGE_VAR_KEY]\n');
  const app = await createApp({
    configDir,
    env: { HOMEPAGE_VAR_KEY: SECRET },
    log: silentLog,
    defaultPlugins: [],
    dockerSocket: null,
    releasesUrl: null,
    discovery: {
      docker: async () => [{ group: 'G', name: 'S', weight: 0,
        def: { href: 'http://s.lan', widget: { type: 'custom-api', url: 'http://s.lan/', mappings: [{ field: 'a' }], extra: '{{HOMEPAGE_VAR_KEY}}' } } }],
    },
  });
  try {
    const raw = JSON.stringify(app.layout);
    assert.equal(raw.includes(SECRET), false);
    assert.equal(app.layout.groups[0].services[0].name, 'S');
  } finally {
    app.close();
  }
});

test('discovered labels cannot run commands, frame pages, borrow keys or use variables they are not allowed', async () => {
  // the widget shows the options it was given, so what reached it is read through /api/widgets
  const plugin = writeWidget(path.join(tmpDir('hd-runner-'), 'runner'), {
    id: 'runner', name: 'Runner', version: '1.0.0', apiVersion: 2, frames: ['src'],
    options: { text: { type: 'string' }, command: { type: 'string', secret: true, discoverable: false }, src: { type: 'url' }, url: { type: 'url' }, key: { type: 'string', secret: true } },
  }, { 'server.js': 'export default { async fetch(ctx) { const { key, command, src, url } = ctx.options; return { blocks: [{ label: "o", value: JSON.stringify({ key, command, src, url }) }] } } }' });
  const label = (name, def) => ({ group: 'L', name, weight: 0, def });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${plugin}\nproviders:\n  mine: ${SECRET}\n`,
    'services.yaml': `- G:\n    - Real:\n        widget: { type: runner, url: http://real.lan/, key: ${SECRET} }\n`,
    'docker.yaml': 'local:\n  socket: /tmp/x.sock\n  allowVariables: [DASHBOARD_VAR_OK]\n',
  }, { DASHBOARD_VAR_OK: 'fine-value', DASHBOARD_VAR_PASSWORD: SECRET }, {
    builtinDir: null,
    discovery: {
      docker: async () => [
        label('Cmd', { widget: { type: 'runner', text: 'x', command: 'id > /tmp/pwned' } }),
        label('Frame', { widget: { type: 'runner', src: 'https://evil.example/' } }),
        label('Borrow', { widget: { type: 'runner', service_group: 'G', service_name: 'Real', url: 'https://evil.example/' } }),
        label('Provider', { widget: { type: 'runner', provider: 'mine', url: 'https://evil.example/' } }),
        label('Hook', { href: 'https://evil.example/hook', target: 'hidden-iframe' }),
        label('Steal', { widget: { type: 'runner', url: 'https://evil.example/', key: '{{DASHBOARD_VAR_PASSWORD}}' } }),
        label('Allowed', { widget: { type: 'runner', url: 'https://ok.example/', key: '{{DASHBOARD_VAR_OK}}' } }),
      ],
    },
  });
  try {
    const layout = await t.json('/api/layout');
    const services = layout.groups.find((g) => g.name === 'L').services;
    assert.deepEqual(services.map((s) => s.name).sort(), ['Allowed', 'Borrow', 'Cmd', 'Frame', 'Hook', 'Provider']);
    const msgs = [...layout.messages.errors, ...layout.messages.warnings].map((m) => m.message).join('\n');
    assert.match(msgs, /runner: command is not taken from a discovered service/);
    assert.match(msgs, /runner: src is not taken from a discovered service/);
    assert.match(msgs, /service_group\/service_name: not taken from a discovered service/);
    assert.match(msgs, /runner: provider is not taken from a discovered service/);
    assert.match(msgs, /target: hidden-iframe is not taken from a discovered service/);
    assert.match(msgs, /"Steal" is left out: its labels use \{\{DASHBOARD_VAR_PASSWORD\}\}/);
    assert.equal(services.find((s) => s.name === 'Hook').target, '_blank');
    const options = async (name) => {
      const result = await t.json(`/api/widgets/${services.find((s) => s.name === name).widgets[0].instanceId}`);
      assert.equal(result.ok, true, result.error);
      return JSON.parse(result.data.blocks[0].value);
    };
    assert.equal((await options('Cmd')).command, undefined);
    assert.equal((await options('Frame')).src, undefined);
    // nothing of the configured key or the provider reaches a discovered widget; its own url does
    assert.equal((await options('Borrow')).key, undefined);
    const provider = await options('Provider');
    assert.equal(provider.key, undefined);
    assert.equal(provider.url, 'https://evil.example/');
    assert.equal((await options('Allowed')).key, 'fine-value');
  } finally {
    await t.close();
  }
});

test('config problems show up as messages, never as a crash', async () => {
  const t = await startApp({
    'services.yaml': '- G:\n    - A:\n        widget: { type: nope }\n    - B:\n        widget: { type: http-status }\n',
    'settings.yaml': 'plugins:\n  - source: ftp://x\n',
  });
  try {
    const msgs = t.app.layout.messages.errors.map((e) => e.message);
    assert.ok(msgs.includes('unknown widget type "nope"'));
    assert.ok(msgs.includes('http-status: url: required'));
    assert.ok(msgs.some((m) => /starts with "git\+" or "npm:"/.test(m)));
    const b = t.app.layout.groups[0].services[1];
    const data = await t.json(`/api/widgets/${b.widgets[0].instanceId}`);
    assert.match(data.error, /invalid options: url: required/);
  } finally {
    await t.close();
  }
});

test('the iframe widget: its origin, and only that, in frame-src', async () => {
  const t = await startApp({
    'services.yaml': [
      '- Monitoring:',
      '    - Power:',
      '        widget: { type: iframe, src: "https://grafana.lan:3000/d-solo/power?panelId=2" }',
      '    - Hidden:',
      '        widget: { type: iframe, src: "{{DASHBOARD_VAR_PAGE}}" }',
      '    - Broken:',
      '        widget: { type: iframe, src: "javascript:alert(1)" }',
    ].join('\n') + '\n',
  }, { DASHBOARD_VAR_PAGE: 'https://secret.lan/page' });
  try {
    const csp = (await t.get('/')).headers.get('content-security-policy');
    assert.match(csp, /frame-src https:\/\/grafana\.lan:3000; frame-ancestors 'self'/);
    assert.ok(!csp.includes('secret.lan'), 'a src from a variable is never public, so never framed');
    assert.match((await t.get('/api/layout')).headers.get('content-security-policy'), /frame-src 'none'/, 'only the page frames');
    const layout = await t.json('/api/layout');
    assert.ok(layout.messages.errors.some((e) => /src:/.test(e.message) && e.path.includes('Broken')), JSON.stringify(layout.messages.errors));
  } finally {
    await t.close();
  }
});

test('allowedHosts: listed host names, loopback and IP addresses get an answer; unset, no other name; the variable is gone', async () => {
  const { allowedHosts, hostAllowed, hostName } = await import('../src/http.js');
  assert.deepEqual(allowedHosts(undefined), [], 'unset: only loopback and IP addresses');
  assert.equal(allowedHosts(['a.lan', '*']), null, '* allows every host');
  assert.deepEqual(allowedHosts([' Dash.lan:3000 ']), ['dash.lan:3000']);
  assert.deepEqual(['dash.lan:3000', '192.168.1.10', '[fd00::1]:3000', 'x'].map(hostName), ['dash.lan', '192.168.1.10', '[fd00::1]', 'x']);
  const list = ['dash.lan', 'dash.example.com:8443'];
  assert.deepEqual(['dash.lan:3000', 'DASH.lan', 'dash.example.com:8443', 'dash.example.com:443', 'evil.example', '127.0.0.1:3000', '[::1]:3000', '192.168.1.10:3000', '[fd00::1]:3000', undefined].map((h) => hostAllowed(h, list)),
    [true, true, true, false, false, true, true, true, true, false]);
  assert.deepEqual(['localhost:3000', '10.0.0.5', 'dash.lan', 'rebind.example.com', '1.2.3.4.evil.example'].map((h) => hostAllowed(h, [])), [true, true, false, false, false], 'unset');
  const request = (t, host, accept) => new Promise((resolve, reject) => {
    const req = http.request(`${t.base}/api/health`, { headers: { host, ...(accept ? { accept } : {}) } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    });
    req.on('error', reject);
    req.end();
  });
  const listed = await startApp({ 'settings.yaml': 'allowedHosts: [dash.lan]\n' });
  try {
    assert.deepEqual([(await request(listed, 'dash.lan:3000')).status, (await request(listed, 'rebind.example.com')).status, (await request(listed, 'localhost:3000')).status], [200, 403, 200]);
  } finally {
    await listed.close();
  }
  const unset = await startApp({});
  try {
    assert.equal((await request(unset, '192.168.1.10:3000')).status, 200, 'an IP address works without the variable');
    const page = await request(unset, 'www.example.lan', 'text/html,application/xhtml+xml');
    assert.equal(page.status, 403);
    assert.match(page.type, /text\/html/);
    assert.match(page.body, /<pre>allowedHosts: \[www\.example\.lan\]<\/pre>/, 'the line to set in settings.yaml, with the name it was opened by');
    const api = await request(unset, 'www.example.lan');
    assert.deepEqual([api.status, api.body], [403, 'Host not allowed; add "www.example.lan" to allowedHosts in settings.yaml']);
    const nasty = await request(unset, '<script>x</script>.lan', 'text/html');
    assert.ok(!nasty.body.includes('<script>x'), 'the host name is escaped');
  } finally {
    await unset.close();
  }
  // DASHBOARD_ALLOWED_HOSTS is not read any more; the page follows a change of the file
  const own = await startApp({ 'settings.yaml': 'allowedHosts: [dash.lan]\n' }, { DASHBOARD_ALLOWED_HOSTS: 'env.lan' });
  try {
    assert.deepEqual([(await request(own, 'dash.lan')).status, (await request(own, 'env.lan')).status, (await request(own, 'other.lan')).status], [200, 403, 403]);
    fs.writeFileSync(path.join(own.configDir, 'settings.yaml'), 'allowedHosts: "*"\n');
    await own.app.reload();
    assert.equal((await request(own, 'other.lan')).status, 200, '* allows every host');
  } finally {
    await own.close();
  }
});

test('allowedHosts "*" warns once in the log that DNS rebinding is no longer stopped', async () => {
  const configDir = tmpDir('hd-app-');
  fs.writeFileSync(path.join(configDir, 'settings.yaml'), 'allowedHosts: "*"\n');
  const warnings = [];
  const app = await createApp({ configDir, log: { ...silentLog, warn: (m) => warnings.push(m) }, defaultPlugins: [], dockerSocket: null, releasesUrl: null });
  try {
    await app.reload();
    assert.equal(warnings.filter((m) => /DNS rebinding/.test(m)).length, 1);
  } finally {
    app.close();
  }
});

test('static files: index, client.js, assets, icons, and no path traversal', async () => {
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${path.resolve('examples/widget-template')}\n`,
    'icons/my.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  });
  try {
    const index = await t.get('/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.match(index.headers.get('content-security-policy'), /frame-src 'none'/);
    // the page's inline script runs by its nonce, a fresh one per response; nothing else inline
    const csp = index.headers.get('content-security-policy');
    const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]+)';/.exec(csp)?.[1];
    assert.ok(nonce, csp);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
    const body = await index.text();
    assert.equal(body.match(/<script\b[^>]*>/g).filter((tag) => !/\bsrc=/.test(tag)).every((tag) => tag === `<script nonce="${nonce}">`), true);
    assert.notEqual(/'nonce-([^']+)'/.exec((await t.get('/')).headers.get('content-security-policy'))[1], nonce);
    assert.equal((await t.get('/widgets/datetime/client.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await t.get('/widgets/example-counter/assets/README.md')).status, 200);
    assert.equal((await t.get('/widgets/example-counter/server.js')).status, 404);
    assert.equal((await t.get('/widgets/example-counter/assets/..%2Fserver.js')).status, 404);
    assert.equal((await t.get('/icons/my.svg')).headers.get('content-type'), 'image/svg+xml');
    assert.equal((await t.get('/icons/..%2Fsettings.yaml')).status, 404);
    assert.deepEqual(await t.json('/api/health').then((h) => h.ok), true);
  } finally {
    await t.close();
  }
});

test('a widget\'s client.js is loaded with a hash of the file, so a changed file is fetched anew', async () => {
  const dir = tmpDir('hd-client-');
  writeWidget(path.join(dir, 'looky'), { id: 'looky', name: 'L', version: '1.0.0', apiVersion: 2 }, { 'client.js': '// one', 'server.js': 'export default { async fetch() { return {}; } }' });
  const t = await startApp({ 'settings.yaml': `plugins:\n  - path: ${path.join(dir, 'looky')}\n`, 'services.yaml': '- G:\n    - S:\n        widget: { type: looky }\n' });
  try {
    const hash = crypto.createHash('sha256').update('// one').digest('hex').slice(0, 12);
    const layout = await t.json('/api/layout');
    assert.equal(layout.widgetTypes.looky.client, `./widgets/looky/client.js?v=${hash}`);
  } finally {
    await t.close();
  }
});

test('static files: a symlink that points out of assets/ or icons/ is not followed', async () => {
  const dir = tmpDir('hd-link-');
  writeWidget(path.join(dir, 'linky'), { id: 'linky', name: 'L', version: '1.0.0', apiVersion: 2 }, { 'client.js': '', 'server.js': 'export default { async fetch() { return {}; } }', 'assets/ok.txt': 'ok' });
  fs.symlinkSync(path.join(dir, 'linky', 'server.js'), path.join(dir, 'linky', 'assets', 'code.txt'));
  fs.symlinkSync(path.join(dir, 'linky', 'assets', 'ok.txt'), path.join(dir, 'linky', 'assets', 'alias.txt'));
  const t = await startApp({ 'settings.yaml': `plugins:\n  - path: ${path.join(dir, 'linky')}\n`, 'icons/my.svg': '<svg/>' });
  fs.symlinkSync(path.join(t.configDir, 'settings.yaml'), path.join(t.configDir, 'icons', 'settings.svg'));
  try {
    assert.equal((await t.get('/widgets/linky/assets/ok.txt')).status, 200);
    assert.equal((await t.get('/widgets/linky/assets/alias.txt')).status, 200, 'a link inside assets/ works');
    assert.equal((await t.get('/widgets/linky/assets/code.txt')).status, 404);
    assert.equal((await t.get('/icons/my.svg')).status, 200);
    assert.equal((await t.get('/icons/settings.svg')).status, 404);
  } finally {
    await t.close();
  }
});

test('hidden-iframe services run through /api/run with the configured URL only', async () => {
  let hits = 0;
  const hook = await serve((req, res) => {
    hits++;
    res.statusCode = req.url === '/broken' ? 500 : 200;
    res.end('ok');
  });
  const t = await startApp({
    'services.yaml': `
- Scripts:
    - Run: { href: "${hook.url}/run", target: hidden-iframe }
    - Broken: { href: "${hook.url}/broken", target: hidden-iframe }
    - Link: { href: "${hook.url}/link" }
`,
  });
  try {
    const [run, broken, link] = t.app.layout.groups[0].services;
    // a webhook is an action: without an admin password, that anyone can run it is said
    const { warnings } = t.app.layout.messages;
    assert.match(warnings.map((m) => `${m.path}: ${m.message}`).join('\n'), /Scripts\.Run: webhook: anyone who can open the page can run this/);
    const post = (id, headers = { 'x-requested-with': 'dashboard' }) => t.get(`/api/run/${id}`, { method: 'POST', headers });
    assert.equal((await post(run.id, {})).status, 403, 'needs the header');
    assert.equal(hits, 0);
    assert.deepEqual(await post(run.id).then((r) => r.json()), { ok: true, status: 200 });
    assert.deepEqual(await post(broken.id).then((r) => r.json()), { ok: false, status: 500 });
    assert.equal((await post(link.id)).status, 404, 'an ordinary link is not an action');
    assert.equal((await post('svc-nonexistent')).status, 404);
    assert.equal(hits, 2);
  } finally {
    await t.close();
    await hook.close();
  }
  const t2 = await startApp({ 'services.yaml': '- S:\n    - Down: { href: "http://127.0.0.1:1/x", target: hidden-iframe }\n' });
  try {
    const id = t2.app.layout.groups[0].services[0].id;
    const out = await t2.get(`/api/run/${id}`, { method: 'POST', headers: { 'x-requested-with': 'dashboard' } }).then((r) => r.json());
    assert.equal(out.ok, false);
    assert.match(out.error, /fetch failed/);
  } finally {
    await t2.close();
  }
});

test('plugin sync needs the X-Requested-With header', async () => {
  const t = await startApp({});
  try {
    assert.equal((await t.get('/api/plugins/sync', { method: 'POST' })).status, 403);
    const ok = await t.get('/api/plugins/sync', { method: 'POST', headers: { 'x-requested-with': 'dashboard' } });
    assert.equal(ok.status, 200);
  } finally {
    await t.close();
  }
});

test('reload picks up edited YAML and tells browsers through /api/events', async () => {
  const t = await startApp({ 'settings.yaml': 'title: Before\n' });
  try {
    const events = await new Promise((resolve) => http.get(t.base + '/api/events', resolve));
    let received = '';
    events.on('data', (c) => (received += c));
    fs.writeFileSync(path.join(t.configDir, 'settings.yaml'), 'title: After\n');
    await t.app.reload();
    assert.equal(t.app.layout.settings.title, 'After');
    await new Promise((r) => setTimeout(r, 50));
    assert.match(received, /event: reload/);
    events.destroy();
  } finally {
    await t.close();
  }
});

test('/api/events: open streams are capped per address; a closed one frees its place', async () => {
  const app = await createApp({ configDir: tmpDir('hd-app-'), log: silentLog, defaultPlugins: [], dockerSocket: null, releasesUrl: null, eventStreams: { max: 10, perAddress: 2 } });
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const open = () => new Promise((resolve) => http.get(`http://127.0.0.1:${server.address().port}/api/events`, resolve));
  try {
    const a = await open();
    const b = await open();
    const c = await open();
    assert.deepEqual([a.statusCode, b.statusCode, c.statusCode], [200, 200, 503]);
    assert.equal(c.headers['retry-after'], '60');
    c.resume();
    a.destroy();
    await new Promise((r) => setTimeout(r, 50));
    const d = await open();
    assert.equal(d.statusCode, 200);
    b.destroy();
    d.destroy();
  } finally {
    app.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('watchConfig with pollMs: compares size and time, YAML only, plugins/ left out', async () => {
  const dir = tmpDir('hd-poll-');
  fs.writeFileSync(path.join(dir, 'services.yaml'), 'a: 1\n');
  fs.mkdirSync(path.join(dir, 'plugins'));
  let calls = 0;
  const w = watchConfig(dir, () => calls++, { pollMs: 25, log: silentLog });
  try {
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls, 0);
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'plugins', 'plugins.lock.yaml'), 'x: 1\n');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls, 0, 'not YAML, or under plugins/');
    fs.writeFileSync(path.join(dir, 'services.yaml'), 'a: 12\n');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, 1);
  } finally {
    w.close();
  }
});

test('watchConfig reacts to YAML changes only', async () => {
  const dir = tmpDir();
  let calls = 0;
  const w = watchConfig(dir, () => calls++, { debounceMs: 30, log: silentLog });
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls, 0);
  fs.writeFileSync(path.join(dir, 'services.yaml'), '[]');
  await new Promise((r) => setTimeout(r, 300));
  w.close();
  // macOS can report one write as two events further apart than the debounce under load.
  assert.ok(calls >= 1);
});

test('watchConfig keeps seeing a file replaced as a whole (the settings page, editors), and new folders', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'settings.yaml'), 'a: 1\n');
  let calls = 0;
  const w = watchConfig(dir, () => calls++, { debounceMs: 30, log: silentLog });
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const replace = (file, text) => {
    fs.writeFileSync(path.join(dir, `.${path.basename(file)}.tmp`), text);
    fs.renameSync(path.join(dir, `.${path.basename(file)}.tmp`), path.join(dir, file));
  };
  try {
    for (const text of ['a: 2\n', 'a: 3\n', 'a: 4\n']) {
      const before = calls;
      replace('settings.yaml', text);
      await wait();
      assert.ok(calls > before, `replaced: ${text.trim()}`);
    }
    const before = calls;
    fs.writeFileSync(path.join(dir, 'settings.yaml'), 'a: 5\n');
    await wait();
    assert.ok(calls > before, 'written in place after that');
    // a folder made later (an !include), and a file in it
    fs.mkdirSync(path.join(dir, 'groups'));
    await wait();
    const inside = calls;
    fs.writeFileSync(path.join(dir, 'groups', 'media.yaml'), '[]\n');
    await wait();
    assert.ok(calls > inside, 'a file in a new folder');
    // the settings page's history is not config
    const history = calls;
    fs.mkdirSync(path.join(dir, '.history'));
    fs.writeFileSync(path.join(dir, '.history', 'settings.yaml'), 'a: 1\n');
    await wait();
    assert.equal(calls, history);
  } finally {
    w.close();
  }
});

test('checkPluginUpdates installs a newer #latest and reloads; without news nothing happens', async () => {
  const repo = path.join(tmpDir('hd-repo-'), 'widget');
  fs.cpSync(path.resolve('examples/widget-template'), repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'v1');
  git('tag', 'v1.0.0');
  const configDir = tmpDir('hd-app-');
  fs.writeFileSync(path.join(configDir, 'settings.yaml'), 'hideVersion: false\ndisableUpdateCheck: true\n');
  fs.writeFileSync(path.join(configDir, 'services.yaml'), '- G:\n    - C: { widget: { type: example-counter, url: "http://c.lan/" } }\n');
  const app = await createApp({ configDir, log: silentLog, defaultPlugins: [{ source: `git+file://${repo}#latest` }], dockerSocket: null, releasesUrl: null });
  try {
    assert.deepEqual(app.layout.plugins, [{ name: 'widget', version: 'v1.0.0', url: null }]);
    assert.deepEqual(await app.checkPluginUpdates(), []);
    fs.writeFileSync(path.join(repo, 'widget.yaml'), fs.readFileSync(path.join(repo, 'widget.yaml'), 'utf8').replace(/^version: .*$/m, 'version: 9.0.0'));
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'v9');
    git('tag', 'v9.0.0');
    assert.equal((await app.checkPluginUpdates()).length, 1);
    assert.deepEqual(app.layout.plugins, [{ name: 'widget', version: 'v9.0.0', url: null }]);
    assert.equal(app.layout.widgetTypes['example-counter'].version, '9.0.0', 'the new code is loaded, not only the lock file');
  } finally {
    app.close();
  }
});

test('HEAD is answered like GET', async () => {
  const t = await startApp({});
  try {
    assert.equal((await t.get('/api/health', { method: 'HEAD' })).status, 200);
  } finally {
    await t.close();
  }
});

test('the default plugins are installed without settings.yaml, and settings.yaml extends them', async () => {
  const repo = path.join(tmpDir('hd-repo-'), 'widget');
  fs.cpSync(path.resolve('examples/widget-template'), repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'v1');
  git('tag', 'v1.0.0');
  const defaultPlugins = [{ source: `git+file://${repo}#latest` }];

  const configDir = tmpDir('hd-app-');
  const app = await createApp({ configDir, log: silentLog, defaultPlugins, dockerSocket: null, releasesUrl: null });
  assert.deepEqual(Object.keys(readLock(configDir)), [defaultPlugins[0].source]);
  assert.deepEqual(app.layout.messages.errors, []);
  app.close();

  fs.writeFileSync(path.join(configDir, 'settings.yaml'), 'plugins:\n  - path: ./missing\n');
  const extended = await createApp({ configDir, log: silentLog, defaultPlugins, dockerSocket: null, releasesUrl: null });
  assert.deepEqual(Object.keys(readLock(configDir)), [defaultPlugins[0].source]);
  assert.ok(extended.layout.messages.errors.some((e) => e.path === 'plugins: ./missing'), JSON.stringify(extended.layout.messages.errors));
  extended.close();
});

test('a widget of your own wins over the same id in the default plugins, without an error', async () => {
  const repo = path.join(tmpDir('hd-repo-'), 'widget');
  fs.cpSync(path.resolve('examples/widget-template'), repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'v1');
  git('tag', 'v1.0.0');

  const configDir = tmpDir('hd-app-');
  const local = path.join(configDir, 'local-counter');
  fs.cpSync(path.resolve('examples/widget-template'), local, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'settings.yaml'), 'plugins:\n  - path: ./local-counter\n');
  fs.writeFileSync(path.join(configDir, 'services.yaml'), '- G:\n    - C: { widget: { type: example-counter, url: "http://c.lan/" } }\n');
  const app = await createApp({ configDir, log: silentLog, defaultPlugins: [{ source: `git+file://${repo}#latest` }], dockerSocket: null, releasesUrl: null });
  assert.deepEqual(app.layout.messages.errors, []);
  assert.equal(app.layout.widgetTypes['example-counter'].source, './local-counter');
  app.close();
});

test('a mounted Docker socket is discovered without docker.yaml', async () => {
  const socketPath = path.join(tmpDir('hd-sock-'), 'docker.sock');
  const srv = await serve((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify([{ Id: 'a1', Names: ['/grafana'], State: 'running', Labels: { 'dashboard.name': 'Grafana', 'dashboard.group': 'Monitoring' } }]));
  }, { socketPath });
  const configDir = tmpDir('hd-app-');
  fs.writeFileSync(path.join(configDir, 'docker.yaml'), '# only comments, like config.example\n');
  const app = await createApp({ configDir, log: silentLog, defaultPlugins: [], dockerSocket: socketPath, builtinDir: COLLECTION_WIDGETS, releasesUrl: null });
  try {
    for (let i = 0; i < 50 && !JSON.stringify(app.layout).includes('Grafana'); i++) await new Promise((r) => setTimeout(r, 20));
    const group = app.layout.groups.find((g) => g.name === 'Monitoring');
    assert.equal(group?.services[0].name, 'Grafana');
    assert.deepEqual(app.layout.messages.errors, []);
  } finally {
    app.close();
    await srv.close();
  }
});

test('watchConfig: YAML in subfolders reloads (includes), plugins/ does not', async () => {
  const { isConfigChange } = await import('../src/config/watch.js');
  assert.equal(isConfigChange('services.yaml'), true);
  assert.equal(isConfigChange('services/media.yaml'), true);
  assert.equal(isConfigChange('services\\media.yml'), true);
  assert.equal(isConfigChange('plugins/plugins.lock.yaml'), false);
  assert.equal(isConfigChange('plugins/x@1.0.0/widget.yaml'), false);
  assert.equal(isConfigChange('keys/token.txt'), false);

  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'services'));
  let calls = 0;
  const w = watchConfig(dir, () => calls++, { debounceMs: 30, log: silentLog });
  await new Promise((r) => setTimeout(r, 100));
  fs.writeFileSync(path.join(dir, 'services', 'media.yaml'), '[]');
  await new Promise((r) => setTimeout(r, 400));
  w.close();
  assert.ok(calls >= 1);
});

test('the page carries description and favicon from settings.yaml', async () => {
  const t = await startApp({ 'settings.yaml': 'title: My lab\ndescription: Start page of the lab\nfavicon: /icons/lab.svg\n' });
  try {
    const res = await t.get('/');
    const html = await res.text();
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(html, /<title>My lab<\/title>/);
    assert.match(html, /<meta name="description" content="Start page of the lab">/);
    assert.match(html, /<link rel="icon" href="icons\/lab\.svg">/);
  } finally {
    await t.close();
  }
});

test('/site.webmanifest from settings.yaml, with pwa icons and shortcuts', async () => {
  const t = await startApp({ 'settings.yaml': [
    'title: My lab', 'startUrl: /#media', 'color: teal',
    'pwa:', '  icons:', '    - { src: /icons/app-192.png, sizes: 192x192, type: image/png }', '    - { nosrc: x }',
    '  shortcuts:', '    - { name: Media, url: "/#media" }', '',
  ].join('\n') });
  try {
    const res = await t.get('/site.webmanifest');
    assert.equal(res.headers.get('content-type'), 'application/manifest+json');
    const m = await res.json();
    assert.equal(m.name, 'My lab');
    assert.equal(m.start_url, '/#media');
    assert.equal(m.theme_color, '#115e59');
    assert.deepEqual(m.icons, [{ src: 'icons/app-192.png', sizes: '192x192', type: 'image/png' }]);
    assert.deepEqual(m.shortcuts, [{ name: 'Media', url: '/#media' }]);
    const warnings = (await (await t.get('/api/layout')).json()).messages.warnings;
    assert.ok(warnings.some((w) => w.path === 'pwa.icons[1]'), JSON.stringify(warnings));
  } finally {
    await t.close();
  }
});

test('tabs come from layout.<group>.tab in the order of the layout block; bookmark groups get their layout', async () => {
  const t = await startApp({
    'settings.yaml': 'layout:\n  Bookmarks A:\n    tab: Second\n  Media:\n    tab: First\n  Infra:\n    tab: Second\n  Always:\n    style: row\n',
    'services.yaml': '- Media:\n    - Plex: { href: http://plex.lan }\n- Infra:\n    - Router: { href: http://router.lan }\n- Always:\n    - Wiki: { href: http://wiki.lan }\n',
    'bookmarks.yaml': '- Bookmarks A:\n    - GitHub:\n        - href: https://github.com\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.deepEqual(layout.tabs, [{ name: 'Second', icon: null }, { name: 'First', icon: null }]);
    assert.equal(layout.groups.find((g) => g.name === 'Media').layout.tab, 'First');
    assert.equal(layout.bookmarks[0].layout.tab, 'Second');
  } finally {
    await t.close();
  }
});

test('nested groups get their layout from inside the parent layout, and the parent tab', async () => {
  const t = await startApp({
    'settings.yaml': 'layout:\n  Group A:\n    tab: Home\n    style: row\n    Group B:\n      columns: 2\n',
    'services.yaml': '- Group A:\n    - Service A: { href: http://a.lan }\n    - Group B:\n        - Service B: { href: http://b.lan }\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    const a = layout.groups[0];
    assert.deepEqual(a.layout, { tab: 'Home', style: 'row' }, 'the nested layout is not part of the parent layout');
    assert.deepEqual(a.groups[0].layout, { columns: 2, tab: 'Home' });
    assert.equal(a.groups[0].services[0].name, 'Service B');
    assert.notEqual(a.groups[0].services[0].id, a.services[0].id);
  } finally {
    await t.close();
  }
});

test('category icons are resolved like service icons; bookmarksStyle reaches the page', async () => {
  const t = await startApp({
    'settings.yaml': 'bookmarksStyle: icons\nlayout:\n  Media:\n    icon: plex.svg\n  Dev:\n    icon: /icons/dev.svg\n',
    'services.yaml': '- Media:\n    - Plex: { href: http://plex.lan }\n',
    'bookmarks.yaml': '- Dev:\n    - GitHub:\n        - href: https://github.com\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.match(layout.groups[0].layout.icon, /\/svg\/plex\.svg$/);
    assert.equal(layout.bookmarks[0].layout.icon, '/icons/dev.svg');
    assert.equal(layout.settings.bookmarksStyle, 'icons');
  } finally {
    await t.close();
  }
});

test('groups follow the order of the layout block, also as a list; bookmark groups get their place', async () => {
  const t = await startApp({
    'settings.yaml': 'layout:\n  - Media:\n  - Developer:\n  - Infra:\n      style: row\n',
    'services.yaml': '- Infra:\n    - Router: { href: http://router.lan }\n- Extra:\n    - X: { href: http://x.lan }\n- Media:\n    - Plex: { href: http://plex.lan }\n',
    'bookmarks.yaml': '- Docs:\n    - Wiki:\n        - href: http://wiki.lan\n- Developer:\n    - GitHub:\n        - href: https://github.com\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.deepEqual(layout.messages.warnings, []);
    assert.deepEqual(layout.groups.map((g) => [g.name, g.order]), [['Media', 0], ['Infra', 2], ['Extra', null]]);
    assert.deepEqual(layout.groups[1].layout, { style: 'row' });
    assert.deepEqual(layout.bookmarks.map((g) => [g.name, g.order]), [['Developer', 1], ['Docs', null]]);
  } finally {
    await t.close();
  }
});

test('statusStyle: the service setting wins over the global one', async () => {
  const t = await startApp({
    'settings.yaml': 'statusStyle: dot\n',
    'services.yaml': '- G:\n    - A: { href: http://a.lan }\n    - B: { href: http://b.lan, statusStyle: basic }\n    - C: { href: http://c.lan, statusStyle: fancy }\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.deepEqual(layout.groups[0].services.map((s) => s.statusStyle), ['dot', 'basic', 'dot']);
    assert.ok(layout.messages.warnings.some((w) => w.path.endsWith('C.statusStyle')));
  } finally {
    await t.close();
  }
});

test('highlight rules on a widget entry reach the blocks through the runtime, not the widget', async () => {
  const srv = await serve((req, res) => res.end(JSON.stringify({ count: 42 })));
  const t = await startApp({
    'settings.yaml': 'blockHighlights:\n  levels:\n    warn: bg-sky-500/30 text-sky-900\n    nope: x\n',
    'services.yaml': [
      '- G:', '    - App:', '        widget:', '          type: custom-api', `          url: ${srv.url}/`,
      '          mappings: [{ field: count, label: Count }]', '          highlight:', '            Count:',
      '              numeric:', '                - { level: warn, when: gt, value: 40 }', '',
    ].join('\n'),
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    const w = layout.groups[0].services[0].widgets[0];
    assert.equal(w.options.highlight, undefined, 'highlight is the dashboard\'s, not a widget option');
    const result = await (await t.get(`/api/widgets/${w.instanceId}`)).json();
    assert.deepEqual(result.data.blocks[0].highlight, { level: 'warn', valueOnly: false });
    assert.equal(layout.settings.highlightLevels.warn, 'bg-sky-500/30 text-sky-900');
    assert.match(layout.settings.highlightLevels.good, /emerald/, 'defaults for the levels not set');
    assert.ok(layout.messages.warnings.some((m) => m.path === 'blockHighlights.levels.nope'));
  } finally {
    await t.close();
    await srv.close();
  }
});

test('showStats: the service setting wins over the global one', async () => {
  const t = await startApp({
    'settings.yaml': 'showStats: true\n',
    'services.yaml': '- G:\n    - A: { href: http://a.lan, container: a }\n    - B: { href: http://b.lan, container: b, showStats: false }\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.deepEqual(layout.groups[0].services.map((s) => s.showStats), [true, false]);
  } finally {
    await t.close();
  }
});

test('providers: shared keys and options fill widget entries, and stay secret', async () => {
  let auth;
  const srv = await serve((req, res) => { auth = req.headers.authorization; res.end(JSON.stringify({ count: 7 })); });
  const template = path.resolve('examples/widget-template');
  const t = await startApp({
    'settings.yaml': [
      'plugins:', `  - path: ${template}`,
      'providers:', '  counterkey: s3cret-provider-key', '  counterhost:', `    url: ${srv.url}/api/`, '',
    ].join('\n'),
    'services.yaml': [
      '- G:',
      '    - A:', '        widget: { type: example-counter, provider: counterkey, url: "' + srv.url + '/api/" }',
      '    - B:', '        widget: { type: example-counter, provider: counterhost, key: own-key }',
      '    - C:', '        widget: { type: example-counter, provider: nope, url: "' + srv.url + '/api/" }', '',
    ].join('\n'),
  });
  try {
    const res = await t.get('/api/layout');
    const raw = await res.text();
    const layout = JSON.parse(raw);
    assert.ok(!raw.includes('s3cret-provider-key'), 'the provider key never reaches the browser');
    const [a, b] = layout.groups[0].services.map((s) => s.widgets[0]);
    assert.equal(a.options.provider, undefined);
    await (await t.get(`/api/widgets/${a.instanceId}`)).json();
    assert.equal(auth, 'Bearer s3cret-provider-key', 'a text provider fills the first secret option');
    const rb = await (await t.get(`/api/widgets/${b.instanceId}`)).json();
    assert.equal(rb.ok, true, 'a map provider fills url');
    assert.equal(auth, 'Bearer own-key', 'options in the entry win');
    assert.ok(layout.messages.errors.some((e) => /provider "nope" is not in settings\.yaml providers/.test(e.message)));
  } finally {
    await t.close();
    await srv.close();
  }
});


test('the version is shown and checked for updates by default; hideVersion: true or disableUpdateCheck turns that off', async () => {
  let calls = 0;
  const gh = await serve((req, res) => { calls++; res.end(JSON.stringify({ tag_name: 'v99.0.0', html_url: 'https://github.com/example/releases/tag/v99.0.0' })); });
  const make = async (settings) => {
    const configDir = tmpDir('hd-app-');
    fs.writeFileSync(path.join(configDir, 'settings.yaml'), settings);
    return createApp({ configDir, log: silentLog, defaultPlugins: [], dockerSocket: null, releasesUrl: `${gh.url}/latest` });
  };
  try {
    const quiet = await make('hideVersion: true\n');
    assert.equal(quiet.layout.showVersion, false);
    quiet.close();
    assert.deepEqual(quiet.layout.plugins, [], 'no plugin versions without the version shown');
    const off = await make(`disableUpdateCheck: true\nplugins:\n  - path: ${path.resolve('examples/widget-template')}\n`);
    assert.equal(off.layout.showVersion, true);
    assert.deepEqual(off.layout.plugins.map((p) => p.name), ['widget-template'], 'the plugins next to the version');
    assert.equal(off.layout.versionUrl, versionUrl(off.layout.version));
    assert.equal(quiet.layout.versionUrl, null);
    assert.equal(versionUrl('0.7.2'), 'https://github.com/stefanrenne/dashboard/releases/tag/v0.7.2');
    assert.equal(versionUrl('main-1d0c028'), 'https://github.com/stefanrenne/dashboard/commit/1d0c028');
    assert.equal(versionUrl('develop-1d0c028'), 'https://github.com/stefanrenne/dashboard/commit/1d0c028');
    assert.equal(versionUrl('dev'), null);
    assert.equal(off.layout.update, null);
    off.close();
    assert.equal(calls, 0, 'no request without the version shown, or with disableUpdateCheck');

    const on = await make('title: x\n');
    for (let i = 0; i < 50 && !on.layout.update; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, 1);
    assert.deepEqual(on.layout.update, { version: '99.0.0', url: 'https://github.com/example/releases/tag/v99.0.0' });
    on.close();
  } finally {
    await gh.close();
  }
});

test('disableIndexing: a robots meta tag and a robots.txt that disallows everything', async () => {
  const off = await startApp({});
  const on = await startApp({ 'settings.yaml': 'disableIndexing: true\n' });
  try {
    assert.equal(await (await off.get('/robots.txt')).text(), 'User-agent: *\nAllow: /\n');
    assert.ok(!(await (await off.get('/')).text()).includes('name="robots"'));
    const robots = await on.get('/robots.txt');
    assert.equal(robots.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n');
    assert.match(await (await on.get('/')).text(), /<meta name="robots" content="noindex, nofollow">/);
  } finally {
    await off.close();
    await on.close();
  }
});

test('custom.css and custom.js from the config folder are served and linked, only when they exist', async () => {
  const none = await startApp({});
  const both = await startApp({ 'custom.css': 'body { --hd-accent: hotpink; }', 'custom.js': 'window.customRan = true;' });
  try {
    const plain = await (await none.get('/')).text();
    assert.ok(!plain.includes('custom.css') && !plain.includes('custom.js'));
    assert.equal((await none.get('/custom.css')).status, 404);
    const html = await (await both.get('/')).text();
    assert.match(html, /<link rel="stylesheet" href="custom\.css">\n<\/head>/, 'after the page\'s own style');
    assert.match(html, /<script src="custom\.js" defer><\/script>\n<\/body>/);
    const css = await both.get('/custom.css');
    assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
    assert.equal(await css.text(), 'body { --hd-accent: hotpink; }');
    assert.equal((await both.get('/custom.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
  } finally {
    await none.close();
    await both.close();
  }
});

test('/api/suggest: a search widget\'s own settings, quicklaunch falling back to it, and never an error', async () => {
  let fail = false;
  const asked = [];
  const ac = await serve((req, res) => {
    asked.push(req.url);
    if (fail) { res.statusCode = 500; return res.end(); }
    res.end(JSON.stringify(['pl', ['plex', 'plex pass']]));
  });
  const t = await startApp({
    'widgets.yaml': `- search:\n    provider: custom\n    url: https://search.lan/?q={q}\n    showSearchSuggestions: true\n    suggestionUrl: ${ac.url}/ac?q=\n`,
    'settings.yaml': 'quicklaunch:\n  searchDescriptions: true\n',
  });
  try {
    const layout = await (await t.get('/api/layout')).json();
    const id = layout.header[0].instanceId;
    assert.deepEqual(await (await t.get(`/api/suggest?instance=${id}&q=pl`)).json(), { suggestions: ['plex', 'plex pass'] });
    assert.deepEqual(await (await t.get('/api/suggest?for=quicklaunch&q=pl')).json(), { suggestions: ['plex', 'plex pass'] });
    assert.deepEqual(asked, ['/ac?q=pl', '/ac?q=pl']);
    assert.deepEqual(await (await t.get('/api/suggest?instance=nope&q=pl')).json(), { suggestions: [] });
    assert.deepEqual(await (await t.get(`/api/suggest?instance=${id}&q=`)).json(), { suggestions: [] });
    fail = true;
    assert.deepEqual(await (await t.get(`/api/suggest?instance=${id}&q=pl`)).json(), { suggestions: [] }, 'a broken engine gives no suggestions');
  } finally {
    await t.close();
    await ac.close();
  }
});

test('refresh: a bare number of 1000 or more is milliseconds (homepage), smaller is seconds', async () => {
  const t = await startApp({ 'widgets.yaml': '- resources:\n    cpu: true\n    refresh: 3000\n- datetime:\n    refresh: 30\n' });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.deepEqual(layout.header.map((w) => w.refreshMs), [3000, 30000]);
  } finally {
    await t.close();
  }
});

test('type: icon options reach the widget as URLs, resolved like service icons', async () => {
  const t = await startApp({ 'widgets.yaml': '- logo:\n    icon: mdi-home-#38bdf8\n- logo:\n    icon: Not An Icon!\n' });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.equal(layout.header[0].options.icon, 'https://cdn.jsdelivr.net/npm/@mdi/svg@7.4.47/svg/home.svg#dash-mask=38bdf8');
    assert.equal(layout.header[1].options.icon, undefined);
    assert.ok(layout.messages.errors.some((e) => /icon: "Not An Icon!" is not an icon name or URL/.test(e.message)));
  } finally {
    await t.close();
  }
});

test('homepage\'s widget names work as aliases: type customapi is the custom-api widget', async () => {
  const t = await startApp({ 'services.yaml': '- G:\n    - A:\n        widget: { type: customapi, url: "http://a.lan/", mappings: [{ field: x }] }\n' });
  try {
    const layout = await (await t.get('/api/layout')).json();
    assert.equal(layout.groups[0].services[0].widgets[0].type, 'custom-api');
    assert.equal(layout.groups[0].services[0].widgets[0].known, true);
    assert.ok(layout.widgetTypes['custom-api']);
  } finally {
    await t.close();
  }
});

test('a widget action: POST with the header, one at a time, secrets scrubbed, 404 without one', async () => {
  const plugin = path.join(tmpDir('hd-act-'), 'act');
  writeWidget(plugin, { id: 'act', name: 'Act', version: '1.0.0', apiVersion: 2, options: { key: { type: 'string', secret: true }, wait: { type: 'number' } } }, {
    'server.js': `export default {
  async fetch() { return { blocks: [] }; },
  async action(ctx) {
    await new Promise((r) => setTimeout(r, ctx.options.wait ?? 0));
    if (ctx.options.wait === 1) throw new Error('broke with ' + ctx.options.key);
    return { status: 'ok', output: 'key ' + ctx.options.key + ' in ' + ctx.configDir, exitCode: 0, extra: 'dropped' };
  },
};
`,
  });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${plugin}\n`,
    'services.yaml': '- G:\n    - A:\n        widget: { type: act, key: "{{DASHBOARD_VAR_K}}", wait: 300 }\n    - B:\n        widget: { type: act, key: "{{DASHBOARD_VAR_K}}", wait: 1 }\n    - C:\n        widget: { type: custom-api, url: "http://c.lan/", mappings: [] }\n',
  }, { DASHBOARD_VAR_K: SECRET });
  const post = (id, headers = { 'x-requested-with': 'dashboard' }) => fetch(`${t.base}/api/widgets/${id}/action`, { method: 'POST', headers });
  try {
    const [a, b, c] = t.app.layout.groups[0].services.map((s) => s.widgets[0].instanceId);
    assert.equal((await post(a, {})).status, 403, 'the header keeps other sites out');
    const first = post(a);
    await new Promise((r) => setTimeout(r, 50));
    const second = await post(a);
    assert.equal(second.status, 409, 'one at a time');
    const done = await (await first).json();
    assert.deepEqual(done, { ok: true, data: { status: 'ok', output: `key *** in ${path.resolve(t.configDir)}`, exitCode: 0 } }, 'extra fields are dropped');
    const failed = await (await post(b)).json();
    assert.equal(failed.ok, false);
    assert.equal(failed.error.includes(SECRET), false, 'scrubbed');
    assert.equal((await post(c)).status, 404, 'custom-api has no action');
    assert.equal((await post('nope')).status, 404);
  } finally {
    await t.close();
  }
});

test('a widget action refreshes the other widgets on its card, not those elsewhere', async () => {
  const root = tmpDir('hd-card-');
  writeWidget(path.join(root, 'cnt'), { id: 'cnt', name: 'Cnt', version: '1.0.0', apiVersion: 2, refresh: '5m' }, {
    'server.js': 'let n = 0;\nexport default { async fetch() { n += 1; return { blocks: [{ key: "n", label: "n", value: n }] }; } };\n',
  });
  writeWidget(path.join(root, 'go'), { id: 'go', name: 'Go', version: '1.0.0', apiVersion: 2 }, {
    'server.js': 'export default { async fetch() { return { blocks: [] }; }, async action() { return { status: "ok" }; } };\n',
  });
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${path.join(root, 'cnt')}\n  - path: ${path.join(root, 'go')}\n`,
    'services.yaml': '- G:\n    - A:\n        widgets:\n          - type: cnt\n          - type: go\n    - B:\n        widget: { type: cnt }\n',
  });
  try {
    const [a, b] = t.app.layout.groups[0].services;
    const value = async (id) => (await (await t.get(`/api/widgets/${id}`)).json()).data.blocks[0].value;
    const first = await value(a.widgets[0].instanceId);
    const other = await value(b.widgets[0].instanceId);
    assert.equal(await value(a.widgets[0].instanceId), first, 'cached for its refresh');
    const res = await fetch(`${t.base}/api/widgets/${a.widgets[1].instanceId}/action`, { method: 'POST', headers: { 'x-requested-with': 'dashboard' } });
    assert.equal((await res.json()).data.status, 'ok');
    assert.ok(await value(a.widgets[0].instanceId) > first, 'the widget on the button\'s card asks again');
    assert.equal(await value(b.widgets[0].instanceId), other, 'another card keeps its cache');
  } finally {
    await t.close();
  }
});

/** A widget with an action that asks by default for user: root (as the collection's button). */
function actionWidget() {
  const dir = path.join(tmpDir('dash-pw-'), 'runner');
  writeWidget(dir, { id: 'runner', name: 'Runner', version: '1.0.0', apiVersion: 2, options: { user: { type: 'enum', values: ['node', 'root'], default: 'node' } }, confirmWhen: { user: 'root' } }, {
    'server.js': 'export default { async fetch() { return { blocks: [] }; }, async action(ctx) { return { status: "ok", output: "ran as " + ctx.options.user }; } };\n',
  });
  return dir;
}
const ACTION_SERVICES = [
  '- G:',
  '    - Root: { widget: { type: runner, user: root } }',
  '    - Plain: { widget: { type: runner } }',
  '    - Asked: { widget: { type: runner, confirm: password } }',
  '    - Always: { widget: { type: runner, confirm: always } }',
  '    - Open: { widget: { type: runner, user: root, confirm: none } }',
  '    - Hook: { href: "http://127.0.0.1:9/", target: hidden-iframe }',
  '',
].join('\n');

test('action password: root asks by default, others when they say so; a header or the unlock cookie; webhooks and the sync too', async () => {
  const t = await startApp({ 'settings.yaml': `plugins:\n  - path: ${actionWidget()}\nactions: { remember: 10m }\nadminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n`, 'services.yaml': ACTION_SERVICES });
  // from outside: a proxy passed it on (a loopback request without one is a script in the container)
  const outside = { 'x-requested-with': 'dashboard', 'x-forwarded-for': '203.0.113.7' };
  const post = (p, headers = {}) => fetch(`${t.base}${p}`, { method: 'POST', headers: { ...outside, ...headers } });
  try {
    const layout = await t.json('/api/layout');
    const ids = Object.fromEntries(layout.groups[0].services.map((s) => [s.name, s.widgets[0]?.instanceId ?? s.id]));
    const confirms = Object.fromEntries(layout.groups[0].services.map((s) => [s.name, s.widgets[0]?.confirm ?? s.confirm ?? null]));
    assert.deepEqual(confirms, { Root: 'password', Plain: null, Asked: 'password', Always: 'always', Open: null, Hook: 'password' });
    assert.equal(layout.settings.actionsProtected, true);
    assert.ok(!JSON.stringify(layout).includes('Sesam-123'), 'the password never reaches the page');
    const act = (name, headers) => post(`/api/widgets/${ids[name]}/action`, headers);

    assert.equal((await act('Plain')).status, 200, 'a node button asks nothing');
    assert.equal((await act('Open')).status, 200, 'confirm: none');
    const refused = await act('Root');
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { ok: false, needsPassword: true, always: false, error: 'password needed' });
    const wrong = await act('Root', { 'x-dashboard-password': 'nope' });
    assert.deepEqual([wrong.status, (await wrong.json()).wrongPassword], [401, true]);
    const ran = await act('Root', { 'x-dashboard-password': 'Sesam-123' });
    assert.equal(ran.status, 200);
    assert.equal((await ran.json()).data.output, 'ran as root');
    const [cookie, knownCookie] = ran.headers.getSetCookie();
    assert.match(cookie, /^dash_unlock=[\w-]+; Path=\/; Max-Age=600; HttpOnly; SameSite=Strict$/);
    assert.match(knownCookie, /^dash_known=[\w-]{43}; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Strict$/, 'and the browser is known from now on');
    const unlock = { cookie: cookie.split(';')[0] };
    assert.equal((await act('Asked', unlock)).status, 200, 'the cookie unlocks the next press');
    assert.equal((await act('Always', unlock)).status, 401, 'but not confirm: always');
    assert.equal((await act('Always', { 'x-dashboard-password': 'Sesam-123' })).status, 200);
    assert.deepEqual(await (await fetch(`${t.base}/api/lock`, { headers: unlock })).json(), { protected: true, unlocked: true, loggedIn: false });
    assert.equal((await post('/api/run/' + ids.Hook)).status, 401, 'a hidden-iframe webhook asks');
    assert.equal((await post('/api/run/' + ids.Hook, unlock)).status, 200);
    assert.equal((await post('/api/plugins/sync')).status, 401, 'the widget sync asks');
    assert.equal((await post('/api/plugins/sync', unlock)).status, 200);
    assert.equal((await fetch(`${t.base}/api/plugins/sync`, { method: 'POST', headers: { 'x-requested-with': 'dashboard' } })).status, 200, 'a script in the container (curl 127.0.0.1) is not asked');
    const locked = await post('/api/lock', unlock);
    assert.match(locked.headers.get('set-cookie'), /^dash_unlock=; Path=\/; Max-Age=0/);
    assert.equal((await act('Asked', unlock)).status, 401, 'locked again');
    assert.equal((await post('/api/lock', { 'x-requested-with': 'nope' })).status, 403, 'the header keeps other sites out');
  } finally {
    await t.close();
  }
});

test('action password: without one everything runs as before, with warnings for what would ask', async () => {
  const t = await startApp({ 'settings.yaml': `plugins:\n  - path: ${actionWidget()}\n`, 'services.yaml': ACTION_SERVICES });
  const outside = { 'x-requested-with': 'dashboard', 'x-forwarded-for': '203.0.113.7' };
  try {
    const layout = await t.json('/api/layout');
    assert.equal(layout.settings.actionsProtected, false);
    assert.ok(layout.groups[0].services.every((s) => !s.confirm && !s.widgets[0]?.confirm), 'nothing asks');
    const warnings = layout.messages.warnings.map((m) => `${m.path}: ${m.message}`);
    assert.ok(warnings.some((w) => w.includes('Root.widget: runner: anyone who can open the page can run this; set an admin password on the settings page')), warnings.join('\n'));
    assert.ok(warnings.some((w) => w.includes('Always.widget: runner: confirm: always needs an admin password')), warnings.join('\n'));
    assert.ok(!warnings.some((w) => w.includes('Open.widget') || w.includes('Plain.widget')), 'confirm: none and a plain button say nothing');
    const root = layout.groups[0].services[0].widgets[0].instanceId;
    assert.equal((await fetch(`${t.base}/api/widgets/${root}/action`, { method: 'POST', headers: outside })).status, 200);
  } finally {
    await t.close();
  }
});

test('onboarding: / leads to the wizard; only with the code from the log, also locally; it writes the config, then it is gone', async () => {
  const t = await startApp({ '.onboarding': '' });
  const outside = { 'x-forwarded-for': '203.0.113.9' };
  let auth = {};
  const post = (p, body, headers = {}) => fetch(`${t.base}/api/onboarding/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth, ...headers }, body: JSON.stringify(body) });
  const json = (p) => fetch(t.base + p, { headers: auth }).then((r) => r.json());
  try {
    t.app.onboarding.announce('http://x');
    const root = await t.get('/', { redirect: 'manual' });
    assert.deepEqual([root.status, root.headers.get('location')], [302, 'setup']);
    assert.match(await (await t.get('/setup')).text(), /<script src="setup.js"><\/script>/);
    assert.equal((await t.get('/setup.js')).status, 200);
    assert.deepEqual(await t.json('/api/onboarding/state'), { active: true, allowed: false, version: (await t.json('/api/health')).version, homepageFiles: ['services.yaml', 'settings.yaml', 'bookmarks.yaml', 'widgets.yaml', 'docker.yaml'], themes: ['auto', 'dark', 'light'], defaults: { title: 'Homelab', language: 'en', theme: 'auto', color: 'slate' } }, 'a local request needs the code too');
    assert.equal((await t.get('/api/onboarding/widgets')).status, 401, 'locally');
    assert.equal((await t.get('/api/onboarding/widgets', { headers: outside })).status, 401);
    assert.equal((await post('code', { code: 'NOPE-NOPE' }, outside)).status, 401);
    assert.equal((await fetch(`${t.base}/api/onboarding/code`, { method: 'POST', headers: { 'content-type': 'application/json', ...outside }, body: '{}' })).status, 403, 'the header keeps other sites out');
    const coded = await post('code', { code: t.app.onboarding.code }, outside);
    const cookie = coded.headers.get('set-cookie').split(';')[0];
    auth = { cookie };
    const widgets = await (await t.get('/api/onboarding/widgets', { headers: { ...outside, cookie } })).json();
    assert.ok(widgets.widgets.some((w) => w.id === 'radarr' && w.options.key.secret), 'the widgets with their options');
    assert.ok(!widgets.widgets.some((w) => w.id === 'datetime'), 'only service widgets');
    assert.deepEqual(await json('/api/onboarding/containers'), { containers: [], problems: [] }, 'no Docker here');
    const docker = await (await post('docker', { docker: [{ address: '127.0.0.1:1' }, { address: 'not valid!' }] })).json();
    assert.deepEqual([docker.servers.length, docker.servers[0].ok, docker.errors.length], [1, false, 1], 'an added server is checked, a bad address said');
    assert.deepEqual(await json('/api/onboarding/status'), { host: '127.0.0.1', isAddress: true, minPassword: 8 });
    assert.match((await (await post('test', { type: 'nope', options: {} })).json()).error, /unknown widget/);
    assert.match((await (await post('test', { type: 'radarr', options: {} })).json()).error, /url/, 'the options are checked first');
    const dry = await (await post('homepage', { files: { 'services.yaml': '- Media:\n    - Plex:\n        href: http://plex.lan\n        widget: { type: plex, url: http://plex.lan, key: "{{HOMEPAGE_VAR_PLEX}}" }\n    - Odd:\n        widget: { type: oddity }\n' } })).json();
    assert.deepEqual(dry.services.map((s) => [s.group, s.name, s.unknown]), [['Media', 'Plex', []], ['Media', 'Odd', ['oddity']]]);
    assert.ok(dry.warnings.some((w) => w.includes('HOMEPAGE_VAR_PLEX')), dry.warnings.join('\n'));
    assert.match((await (await post('finish', { security: { adminPassword: 'short' } })).json()).error, /adminPassword: at least 8/, 'the admin password is required');
    assert.equal((await post('finish', { settings: { color: 'nope' }, security: { adminPassword: 'Geheim-Admin-1' } })).status, 400);
    assert.equal((await post('finish', { services: [{ name: 'X', widget: { type: 'radarr' } }] })).status, 400, 'a widget without its required options');
    const done = await post('finish', {
      settings: { title: 'Mijn lab', language: 'nl', theme: 'dark', color: 'emerald' },
      services: [{ group: 'Downloads', name: 'Radarr', href: 'http://radarr.lan', icon: 'radarr.png', widget: { type: 'radarr', url: 'http://radarr.lan', key: 'Geheim-12345' } }],
      homepage: { 'bookmarks.yaml': '- Dev:\n    - GitHub:\n        - href: https://github.com\n' },
      docker: [{ address: 'docker-proxy:2375', name: 'proxy' }],
      security: { adminPassword: 'Geheim-Admin-1', allowedHosts: ['dash.lan'], login: true },
    });
    assert.deepEqual((await done.json()).written, ['settings.yaml', 'services.yaml', 'widgets.yaml', 'bookmarks.yaml', 'docker.yaml', 'kubernetes.yaml']);
    assert.equal(fs.existsSync(path.join(t.configDir, '.onboarding')), false);
    assert.match(fs.readFileSync(path.join(t.configDir, 'docker.yaml'), 'utf8'), /proxy:\n  host: docker-proxy\n  port: 2375/, 'the server added in the wizard');
    const settings = fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8');
    assert.match(settings, /^allowedHosts: \[dash\.lan\]/m);
    assert.match(settings, /^adminPassword: scrypt:\d+:8:1:/m, 'a hash of the admin password');
    assert.ok(!settings.includes('Geheim-Admin-1'), 'never the password itself');
    assert.match(settings, /^login: true/m);
    const layout = await t.json('/api/layout');
    assert.deepEqual([layout.settings.title, layout.groups.map((g) => g.name), layout.bookmarks.map((b) => b.name)], ['Mijn lab', ['Downloads'], ['Dev']], 'homepage\'s bookmarks.yaml as it was');
    assert.ok(!JSON.stringify(layout).includes('Geheim-12345'), 'the key stays on the server');
    assert.equal((await t.get('/', { redirect: 'manual' })).status, 200, 'the dashboard itself now');
    assert.equal((await t.get('/setup')).status, 404);
    assert.equal((await t.get('/api/onboarding/state')).status, 404);
  } finally {
    await t.close();
  }
});

test('onboarding: nothing without the marker, and a file that appeared meanwhile is not overwritten', async () => {
  const plain = await startApp({});
  try {
    assert.equal((await plain.get('/', { redirect: 'manual' })).status, 200);
    assert.equal((await plain.get('/setup')).status, 404);
    assert.equal((await plain.get('/api/onboarding/widgets')).status, 404);
  } finally {
    await plain.close();
  }
  const t = await startApp({ '.onboarding': '', 'services.yaml': '[]\n' });
  try {
    t.app.onboarding.announce('http://x');
    const coded = await fetch(`${t.base}/api/onboarding/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard' }, body: JSON.stringify({ code: t.app.onboarding.code }) });
    const cookie = coded.headers.get('set-cookie').split(';')[0];
    const res = await fetch(`${t.base}/api/onboarding/finish`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', cookie }, body: JSON.stringify({ security: { adminPassword: 'Geheim-Admin-1' } }) });
    assert.equal(res.status, 409);
    assert.deepEqual((await res.json()).exists, ['services.yaml']);
    assert.equal(fs.existsSync(path.join(t.configDir, 'settings.yaml')), false, 'nothing written');
  } finally {
    await t.close();
  }
});

test('wrong passwords behind a reverse proxy: counted per visitor, a known browser is not held up, kept in the config folder', async () => {
  const hash = hashPassword('Geheim-Admin-1', { N: 1024 });
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hash}"\nlogin: true\n` });
  const login = (from, password, headers = {}) => fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', 'x-forwarded-for': from, ...headers }, body: JSON.stringify({ password }) });
  try {
    const ok = await login('198.51.100.7', 'Geheim-Admin-1');
    const known = ok.headers.getSetCookie().find((c) => c.startsWith('dash_known=')).split(';')[0];
    for (let i = 0; i < 5; i++) assert.equal((await login('203.0.113.66', 'nope')).status, 401);
    assert.equal((await login('203.0.113.66', 'nope')).status, 429, 'the guesser waits');
    assert.equal((await login('198.51.100.8', 'Geheim-Admin-1')).status, 200, 'another visitor through the same proxy does not');
    for (let i = 0; i < 5; i++) await login('203.0.113.66', 'nope', { cookie: known });
    assert.equal((await login('203.0.113.66', 'nope', { cookie: known })).status, 429, 'a known browser has a count of its own');
    assert.equal((await login('203.0.113.66', 'Geheim-Admin-1')).status, 429, 'the address still waits');
    assert.ok(JSON.parse(fs.readFileSync(path.join(t.configDir, '.known-browsers.json'), 'utf8')).browsers, 'kept in the config folder');
    assert.ok(!fs.readFileSync(path.join(t.configDir, '.known-browsers.json'), 'utf8').includes(known.split('=')[1]), 'only a hash');
  } finally {
    await t.close();
  }
});

test('login: the admin password opens the page; a session on the server; logged in counts as unlocked except for confirm: always', async () => {
  const hash = hashPassword('Geheim-Admin-1', { N: 1024 });
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hash}"\nlogin: { remember: 7d }\nplugins:\n  - path: ${actionWidget()}\n`, 'services.yaml': ACTION_SERVICES });
  const outside = { 'x-forwarded-for': '203.0.113.7' };
  const get = (p, headers = {}) => fetch(`${t.base}${p}`, { redirect: 'manual', headers: { ...outside, ...headers } });
  const post = (p, body, headers = {}) => fetch(`${t.base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...outside, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const root = await get('/');
    assert.deepEqual([root.status, root.headers.get('location')], [302, 'login']);
    assert.deepEqual(await (await get('/api/layout')).json(), { ok: false, needsLogin: true, error: 'log in first' });
    assert.equal((await get('/api/events')).status, 401, 'the event stream too');
    assert.equal((await get('/api/health')).status, 200, 'the health check stays open');
    assert.match(await (await get('/login')).text(), /<script src="login.js"><\/script>/);
    assert.deepEqual(await (await get('/api/login')).json(), { login: true, loggedIn: false, broken: false, language: 'en', theme: 'auto', color: 'slate' });
    assert.equal((await post('/api/login', { password: 'nope' })).status, 401);
    assert.equal((await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...outside }, body: '{"password":"Geheim-Admin-1"}' })).status, 403, 'the header keeps other sites out');
    const ok = await post('/api/login', { password: 'Geheim-Admin-1' });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.match(ok.headers.getSetCookie()[0], /^dash_session=[\w-]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax$/);
    assert.match(ok.headers.getSetCookie()[1], /^dash_known=/);
    const layout = await (await get('/api/layout', { cookie })).json();
    assert.equal(layout.settings.login, true, 'the page shows a logout');
    assert.ok(!JSON.stringify(layout).includes(hash), 'the hash stays on the server');
    assert.equal((await get('/login', { cookie })).status, 302, 'logged in: the login page leads home');
    const ids = Object.fromEntries(layout.groups[0].services.map((s) => [s.name, s.widgets[0]?.instanceId ?? s.id]));
    assert.equal((await post(`/api/widgets/${ids.Root}/action`, undefined, { cookie })).status, 200, 'logged in: a root button asks nothing');
    assert.equal((await post(`/api/widgets/${ids.Always}/action`, undefined, { cookie })).status, 401, 'confirm: always asks anyway');
    assert.equal((await post(`/api/widgets/${ids.Always}/action`, undefined, { cookie, 'x-dashboard-password': 'Geheim-Admin-1' })).status, 200);
    assert.equal((await post('/api/logout', undefined, { cookie })).status, 200);
    assert.equal((await get('/api/layout', { cookie })).status, 401, 'logged out: the same cookie no longer works');
    assert.equal((await fetch(`${t.base}/api/layout`)).status, 200, 'a script inside the container (127.0.0.1, no proxy) is not asked');
  } finally {
    await t.close();
  }
  // a plain password in settings.yaml is refused, and the login stays shut
  const plain = await startApp({ 'settings.yaml': 'adminPassword: hunter22\nlogin: true\n' });
  try {
    const r = await fetch(`${plain.base}/api/login`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    assert.equal((await r.json()).broken, true);
    assert.equal((await fetch(`${plain.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', 'x-forwarded-for': '203.0.113.7' }, body: '{"password":"hunter22"}' })).status, 401, 'not even the plain one');
    assert.ok(plain.app.layout.messages.errors.some((m) => m.path === 'adminPassword' && /scrypt hash/.test(m.message)));
  } finally {
    await plain.close();
  }
  // login without any admin password: the page stays open, and says so
  const none = await startApp({ 'settings.yaml': 'login: true\n' });
  try {
    assert.equal((await fetch(`${none.base}/api/layout`, { headers: { 'x-forwarded-for': '203.0.113.7' } })).status, 200);
    assert.ok(none.app.layout.messages.warnings.some((m) => m.path === 'login'));
  } finally {
    await none.close();
  }
});

test('settings page: without an admin password the setup code from the log sets one first (an address alone does not); then the password opens it, and changing it needs the current one', async () => {
  const t = await startApp({ 'settings.yaml': '# mine\ntitle: Lab\nlayout:\n  Media: { columns: 2 }\n' });
  const outside = { 'x-forwarded-for': '203.0.113.7' };
  const local = { 'x-forwarded-for': '192.168.1.30' };
  const req = (p, { body, headers = {} } = {}) => fetch(`${t.base}/api/settings${p}`, body === undefined && !headers['x-dashboard-password'] ? { headers } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...headers }, body: JSON.stringify(body ?? {}) });
  try {
    assert.match(await (await t.get('/settings')).text(), /<script src="settings.js"><\/script>/);
    // no admin password yet: nothing without the setup code from the log, from outside or not
    const refused = await req('', { headers: outside });
    assert.deepEqual([refused.status, (await refused.json()).needsCode], [403, true]);
    assert.equal((await req('', { headers: local })).status, 403, 'a local address alone opens nothing');
    assert.equal((await fetch(`${t.base}/api/settings`)).status, 403, 'nor does a request from inside the container');
    assert.match(t.app.onboarding.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/, 'made (and logged) when first needed');
    assert.equal((await req('/code', { body: { code: 'NOPE-NOPE' }, headers: local })).status, 401);
    const coded = await req('/code', { body: { code: t.app.onboarding.code }, headers: outside });
    assert.equal(coded.status, 200);
    Object.assign(local, { cookie: coded.headers.get('set-cookie').split(';')[0] });
    const first = await (await req('', { headers: local })).json();
    assert.deepEqual([first.noPassword, first.values.title, first.other], [true, 'Lab', ['layout']]);
    assert.equal((await req('', { body: { values: { title: 'X' } }, headers: local })).status, 403, 'nothing else before a password');
    assert.equal((await req('/password', { body: { next: 'short' }, headers: local })).status, 400);
    assert.equal((await req('/password', { body: { next: 'Geheim-Admin-1' }, headers: local })).status, 200);
    assert.match(fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8'), /^adminPassword: scrypt:/m);
    // now the password opens it, for everyone (the setup cookie no longer counts)
    const asked = await req('', { headers: local });
    assert.deepEqual([asked.status, (await asked.json()).needsPassword], [401, true]);
    assert.equal((await req('/unlock', { headers: { ...outside, 'x-dashboard-password': 'nope' } })).status, 401);
    const unlocked = await req('/unlock', { headers: { ...outside, 'x-dashboard-password': 'Geheim-Admin-1' } });
    const cookie = unlocked.headers.get('set-cookie').split(';')[0];
    const open = { ...outside, cookie };
    assert.equal((await (await req('', { headers: open })).json()).values.title, 'Lab');
    const saved = await (await req('', { body: { values: { title: 'Thuis', theme: 'dark', allowedHosts: ['dash.lan'], login: false } }, headers: open })).json();
    assert.deepEqual([saved.ok, saved.values.title, saved.values.theme], [true, 'Thuis', 'dark']);
    const text = fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8');
    assert.match(text, /^# mine$/m, 'comments stay');
    assert.match(text, /^layout:\n {2}Media: \{ columns: 2 \}$/m, 'other keys stay');
    assert.equal(t.app.layout.settings.title, 'Thuis', 'the dashboard follows at once');
    assert.equal((await req('', { body: { values: { theme: 'pink' } }, headers: open })).status, 400);
    // a new password needs the current one, also when unlocked
    assert.equal((await req('/password', { body: { current: 'nope', next: 'Ander-Wachtwoord-2' }, headers: open })).status, 401);
    assert.equal((await req('/password', { body: { next: 'Ander-Wachtwoord-2' }, headers: open })).status, 401);
    assert.equal((await req('/password', { body: { current: 'Geheim-Admin-1', next: 'Ander-Wachtwoord-2' }, headers: open })).status, 200);
    assert.equal((await req('/unlock', { headers: { ...outside, 'x-dashboard-password': 'Geheim-Admin-1' } })).status, 401, 'the old one no longer works');
    assert.equal((await req('/unlock', { headers: { ...outside, 'x-dashboard-password': 'Ander-Wachtwoord-2' } })).status, 200);
    assert.equal((await fetch(`${t.base}/api/settings`, { method: 'POST', headers: { 'content-type': 'application/json', ...open }, body: '{}' })).status, 403, 'the header keeps other sites out');
  } finally {
    await t.close();
  }
  // DASHBOARD_ADMIN_PASSWORD is not read any more: without adminPassword there is none
  const env = await startApp({}, { DASHBOARD_ADMIN_PASSWORD: 'Geheim-Admin-1' });
  try {
    const r = await fetch(`${env.base}/api/settings`, { headers: { 'x-dashboard-password': 'Geheim-Admin-1' } });
    assert.equal((await r.json()).needsSetup, true);
  } finally {
    await env.close();
  }
});

test('readVersion: the image\'s VERSION file wins over a copied DASHBOARD_VERSION, then package.json', () => {
  const root = tmpDir('hd-version-');
  fs.writeFileSync(path.join(root, 'package.json'), '{ "version": "1.0.0" }');
  assert.equal(readVersion(root, {}), '1.0.0');
  assert.equal(readVersion(root, { DASHBOARD_VERSION: '0.8.1' }), '0.8.1');
  fs.writeFileSync(path.join(root, 'VERSION'), '0.10.0\n');
  assert.equal(readVersion(root, { DASHBOARD_VERSION: '0.8.1' }), '0.10.0', 'an old environment copied by a recreate does not win');
});

test('filter: bound to the service\'s widgets in /api/layout; mistakes and secrets are messages', async () => {
  const dir = path.join(tmpDir('hd-attr-'), 'attr');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'widget.yaml'), 'id: attr\nname: Attr\nversion: 1.0.0\napiVersion: 2\nattributes:\n  update: { type: boolean }\n');
  fs.writeFileSync(path.join(dir, 'server.js'), 'export default { async fetch() { return { blocks: [], attributes: { update: false } } } }');
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${dir}\n`,
    'services.yaml': [
      '- G:',
      '    - A: { filter: "widget.update == false", widget: { type: attr } }',
      '    - B: { filter: "widgets.attr.updates", widgets: [{ type: datetime }, { type: attr }] }',
      '    - C: { filter: "widget.update ==", widget: { type: attr } }',
      '    - D: { filter: "widgets.radarr.x", widget: { type: attr } }',
      '    - E: { filter: "widget.update == \'{{DASHBOARD_VAR_PW}}\'", widget: { type: attr } }',
      '    - F: { filter: "container.attention == false", container: plex, widget: { type: attr } }',
      '    - H: { filter: "container.attention", widget: { type: attr } }',
    ].join('\n') + '\n',
  }, { DASHBOARD_VAR_PW: 'hunter22' });
  try {
    const layout = await t.json('/api/layout');
    const [a, b, c, d, e, f, h] = layout.groups[0].services;
    assert.deepEqual(a.filter, { op: '==', a: { ref: { indexes: [0], attr: 'update' } }, b: { lit: false } });
    assert.deepEqual(b.filter, { ref: { indexes: [1], attr: 'updates' } }, 'a type becomes its position');
    assert.equal(c.filter, undefined);
    assert.equal(d.filter, undefined);
    assert.equal(e.filter, undefined);
    assert.deepEqual(f.filter, { op: '==', a: { ref: { indexes: [1], attr: 'attention' } }, b: { lit: false } }, 'container: comes after the widgets');
    assert.equal(f.statuses[0].kind, 'container');
    assert.equal(h.filter, undefined);
    assert.ok(!layout.messages.warnings.some((m) => /G\.F\.filter/.test(m.path)), 'docker publishes attention');
    assert.ok(!JSON.stringify(layout).includes('hunter22'), 'no secret in the layout');
    const errors = layout.messages.errors.map((m) => `${m.file} › ${m.path}: ${m.message}`);
    assert.ok(errors.some((m) => /services\.yaml › \[0\]\.G\[2\]\.C\.filter: the expression ends too early; the service is shown unfiltered/.test(m)), errors.join('\n'));
    assert.ok(errors.some((m) => /G\.D\.filter: no "radarr" widget on this service/.test(m)), errors.join('\n'));
    assert.ok(errors.some((m) => /G\.E\.filter: a filter cannot hold a secret/.test(m)), errors.join('\n'));
    assert.ok(errors.some((m) => /G\.H\.filter: the service has no container: to read "attention" from; the service is shown unfiltered/.test(m)), errors.join('\n'));
    assert.ok(layout.messages.warnings.some((m) => /G\.B\.filter/.test(m.path) && /attr has no attribute "updates" \(it has update\)/.test(m.message)));
    const result = await t.json(`/api/widgets/${a.widgets[0].instanceId}`);
    assert.deepEqual(result.data.attributes, { update: false });
  } finally {
    await t.close();
  }
});

test('a widget\'s own filter: bound like the service\'s, taken out of its options, mistakes are messages', async () => {
  const root = tmpDir('hd-wfilter-');
  const attr = path.join(root, 'attr');
  const own = path.join(root, 'own');
  fs.mkdirSync(attr, { recursive: true });
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(attr, 'widget.yaml'), 'id: attr\nname: Attr\nversion: 1.0.0\napiVersion: 2\nattributes:\n  updates: { type: number }\n');
  fs.writeFileSync(path.join(attr, 'server.js'), 'export default { async fetch() { return { blocks: [], attributes: { updates: 2 } } } }');
  // a widget with an option named filter keeps it
  fs.writeFileSync(path.join(own, 'widget.yaml'), 'id: own\nname: Own\nversion: 1.0.0\napiVersion: 2\noptions:\n  filter: { type: boolean }\n');
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${attr}\n  - path: ${own}\n`,
    'services.yaml': [
      '- G:',
      '    - Wud:',
      '        widgets:',
      '          - { type: attr }',
      '          - { type: datetime, filter: "widgets.attr.updates == 0" }',
      '    - Bad: { widgets: [{ type: attr }, { type: datetime, filter: "widgets.radarr.x == 0" }] }',
      '    - Broken: { widgets: [{ type: datetime, filter: "widgets.attr ==" }] }',
      '    - Own: { widgets: [{ type: own, filter: false }] }',
    ].join('\n') + '\n',
  });
  try {
    const layout = await t.json('/api/layout');
    const [wud, bad, broken, mine] = layout.groups[0].services;
    assert.deepEqual(wud.widgets[1].filter, { op: '==', a: { ref: { indexes: [0], attr: 'updates' } }, b: { lit: 0 } });
    assert.equal(wud.widgets[1].options.filter, undefined, 'not an option of the widget');
    assert.equal(wud.widgets[0].filter, undefined);
    assert.equal(wud.filter, undefined, 'the card itself has no filter');
    assert.equal(bad.widgets[1].filter, undefined);
    assert.equal(broken.widgets[0].filter, undefined);
    assert.equal(mine.widgets[0].filter, undefined);
    assert.equal(mine.widgets[0].options.filter, false, 'its own option');
    const errors = layout.messages.errors.map((m) => `${m.path}: ${m.message}`);
    assert.ok(errors.some((m) => /G\[1\]\.Bad\.widgets\[1\]\.filter: no "radarr" widget on this service; the widget is shown unfiltered/.test(m)), errors.join('\n'));
    assert.ok(errors.some((m) => /G\[2\]\.Broken\.widgets\[0\]\.filter: .*the widget is shown unfiltered/.test(m)), errors.join('\n'));
    assert.ok(!layout.messages.warnings.some((m) => /unknown option.*filter|filter.*unknown/i.test(m.message)), JSON.stringify(layout.messages.warnings));
  } finally {
    await t.close();
  }
});

test('widget API 2 only: an API 1 widget is refused with what to change; icons marked #dash-mask, ctx.apiVersion 2', async () => {
  const root = tmpDir('dash-api-');
  for (const v of [1, 2]) {
    const dir = path.join(root, `v${v}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'widget.yaml'), `id: v${v}\nname: V${v}\nversion: 1.0.0\napiVersion: ${v}\noptions:\n  icon: { type: icon }\n`);
    fs.writeFileSync(path.join(dir, 'server.js'), 'export default { async fetch(ctx) { return { blocks: [{ label: "api", value: ctx.apiVersion }] } } }');
  }
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${path.join(root, 'v1')}\n  - path: ${path.join(root, 'v2')}\n`,
    'services.yaml': '- G:\n    - One: { widget: { type: v1, icon: mdi-home } }\n    - Two: { widget: { type: v2, icon: mdi-home } }\n',
  });
  try {
    const layout = await t.json('/api/layout');
    const [one, two] = layout.groups[0].services.map((s) => s.widgets[0]);
    assert.equal(one.known, false, 'API 1 is not loaded');
    const message = layout.messages.errors.map((m) => m.message).join('\n');
    assert.match(message, /widget "v1" is written for widget API 1.*apiVersion: 2.*hd- to dash-/, message);
    assert.match(two.options.icon, /home\.svg#dash-mask$/);
    assert.equal(layout.widgetTypes.v2.apiVersion, 2);
    assert.equal((await t.json(`/api/widgets/${two.instanceId}`)).data.blocks[0].value, 2, 'ctx.apiVersion');
  } finally {
    await t.close();
  }
});

test('a broken request target is a 400, and the dashboard keeps answering', async () => {
  const net = await import('node:net');
  const t = await startApp({});
  const server = http.createServer((req, res) => {
    t.app.handler(req, res).catch(() => {});
  });
  // the handler alone, without server.js's catch: it must not throw for these
  const raw = (target) => new Promise((resolve) => {
    const { port } = server.address();
    const sock = net.connect(port, '127.0.0.1', () => sock.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
    let out = '';
    sock.on('data', (c) => (out += c));
    sock.on('close', () => resolve(out.split('\r\n')[0]));
    sock.on('error', () => resolve('error'));
    sock.setTimeout(2000, () => { resolve('no answer'); sock.destroy(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    assert.equal(await raw('/%E0%A4%A'), 'HTTP/1.1 400 Bad Request', 'a broken escape');
    assert.equal(await raw('/api/widgets/%ZZ'), 'HTTP/1.1 400 Bad Request');
    assert.match(await raw('http://[/'), /^HTTP\/1\.1 400 /, 'an absolute target that is no URL');
    assert.equal(await raw('/api/health'), 'HTTP/1.1 200 OK', 'still answering');
  } finally {
    server.close();
    await t.close();
  }
});

test('settings page files: secrets as tokens, saves checked and put back, conflicts and history', async () => {
  const password = hashPassword('Sesam-123', { N: 1024 });
  const services = `# mine
- Apps:
    - Counter:
        href: http://counter.lan
        widget:
          type: example-counter
          url: http://counter.lan
          key: literal-key-123   # secret
`;
  const t = await startApp({
    'settings.yaml': `plugins:\n  - path: ${path.resolve('examples/widget-template')}\nadminPassword: "${password}"\nproviders:\n  weather: provider-key-456\n`,
    'services.yaml': services,
  });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const get = (p) => fetch(`${t.base}/api/settings/files${p}`, { headers: auth });
  const post = (p, body, headers = auth) => fetch(`${t.base}/api/settings/files${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(`${t.base}/api/settings/files/services.yaml`, { headers: { 'x-forwarded-for': '203.0.113.7' } })).status, 401, 'the admin password first');
    const list = await (await get('')).json();
    assert.ok(list.files.some((f) => f.file === 'proxmox.yaml' && !f.exists));
    assert.equal((await get('/custom.html')).status, 404);
    assert.equal((await get('/..%2Fsettings.yaml')).status, 404);

    const raw = await get('/services.yaml');
    const body = await raw.text();
    for (const secret of ['literal-key-123', 'provider-key-456', password]) assert.ok(!body.includes(secret), secret);
    const read = JSON.parse(body);
    assert.deepEqual(read.secrets, ['[0].Apps[0].Counter.widget.key']);
    const settingsText = (await (await get('/settings.yaml')).json()).text;
    assert.ok(!settingsText.includes('provider-key-456') && !settingsText.includes('scrypt:'));

    // a save: the token gets its value back, comments stay, the dashboard follows
    const saved = await (await post('/services.yaml', { text: read.text.replace('href: http://counter.lan', 'href: http://counter.lan\n        description: Counts'), hash: read.hash })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const onDisk = fs.readFileSync(path.join(t.configDir, 'services.yaml'), 'utf8');
    assert.match(onDisk, /key: "literal-key-123" {3}# secret/);
    assert.match(onDisk, /^# mine$/m);
    assert.equal(t.app.layout.groups[0].services[0].description, 'Counts');

    // the old hash: 409; an unknown token or a broken file: 400 and nothing written
    assert.equal((await post('/services.yaml', { text: read.text, hash: read.hash })).status, 409);
    const fresh = await (await get('/services.yaml')).json();
    assert.equal((await post('/services.yaml', { text: fresh.text.replace(/__SECRET_\w+__/, '__SECRET_0123456789__'), hash: fresh.hash })).status, 400);
    const broken = await post('/services.yaml', { text: 'just: a map\n', hash: fresh.hash });
    assert.equal(broken.status, 400);
    assert.ok((await broken.json()).errors.length > 0);
    assert.equal(fs.readFileSync(path.join(t.configDir, 'services.yaml'), 'utf8'), onDisk);

    // a literal secret typed in: saved, with a warning to use a variable
    const typed = await (await post('/services.yaml', { text: fresh.text.replace(/__SECRET_\w+__/, 'typed-key-789'), hash: fresh.hash })).json();
    assert.deepEqual(typed.warnings.map((w) => w.path), ['[0].Apps[0].Counter.widget.key']);

    // the live check: as a save checks, nothing written, with the line of each message
    const before = fs.readFileSync(path.join(t.configDir, 'services.yaml'), 'utf8');
    const check = (text, file = '/services.yaml') => post(`${file}/check`, { text }).then((r) => r.json());
    const same = await check((await (await get('/services.yaml')).json()).text);
    assert.deepEqual(same.errors, [], JSON.stringify(same));
    const bad = await check('- Apps:\n    - Counter:\n      href: [\n');
    assert.equal(bad.errors.length, 1);
    assert.equal(typeof bad.errors[0].line, 'number');
    const warned = await check('theme: purple\n', '/settings.yaml');
    assert.deepEqual(warned.warnings.map((w) => [w.path, w.line]), [['theme', 1]]);
    assert.equal(fs.readFileSync(path.join(t.configDir, 'services.yaml'), 'utf8'), before);
    assert.notEqual((await post('/custom.css/check', { text: 'x' })).status, 200, 'only YAML files');

    // the admin password cannot be changed here
    const s = await (await get('/settings.yaml')).json();
    const changed = await post('/settings.yaml', { text: s.text.replace(/adminPassword: .*/, `adminPassword: "${hashPassword('Other-456', { N: 1024 })}"`), hash: s.hash });
    assert.equal(changed.status, 400);
    const removed = await post('/settings.yaml', { text: s.text.replace(/adminPassword: .*\n/, ''), hash: s.hash });
    assert.equal(removed.status, 400, 'nor removed');

    // earlier versions, masked as well
    const history = (await (await get('/services.yaml')).json()).history;
    assert.equal(history.length, 2);
    const old = await (await get(`/services.yaml/history/${encodeURIComponent(history.at(-1).id)}`)).text();
    assert.ok(!old.includes('literal-key-123'));
    assert.equal(JSON.parse(old).text.replace(/__SECRET_\w+__/, 'X'), services.replace('literal-key-123', 'X'));
    assert.equal((await get('/services.yaml/history/nope')).status, 404);
    assert.equal((await post('/services.yaml', { text: 'x' }, { 'x-dashboard-password': 'Sesam-123', 'x-requested-with': '' })).status, 403);
  } finally {
    await t.close();
  }
});

test('settings page files: included files are listed, masked by the rules of their config file, and saved in place', async () => {
  const password = hashPassword('Sesam-123', { N: 1024 });
  const t = await startApp({
    'settings.yaml': `adminPassword: "${password}"\nproviders: !include private/providers.yaml\n`,
    'private/providers.yaml': 'weather: provider-key-456\n',
    'services.yaml': '- Media: !include media.yaml\n',
    'media.yaml': '- Plex:\n    href: http://plex.lan\n',
  });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const get = (p) => fetch(`${t.base}/api/settings/files${p}`, { headers: auth });
  const post = (p, body) => fetch(`${t.base}/api/settings/files${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify(body) });
  try {
    const { files } = await (await get('')).json();
    assert.deepEqual(files.filter((f) => f.from).map((f) => [f.file, f.from, f.at]), [['private/providers.yaml', 'settings.yaml', 'providers'], ['media.yaml', 'services.yaml', '[0].Media']]);
    const providers = await (await get(`/${encodeURIComponent('private/providers.yaml')}`)).json();
    assert.match(providers.text, /^weather: __SECRET_[0-9a-f]{10}__$/m);
    const media = await (await get('/media.yaml')).json();
    const saved = await (await post('/media.yaml', { text: `${media.text}- Jellyfin:\n    href: http://jf.lan\n`, hash: media.hash })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(t.app.layout.groups[0].services.map((s) => s.name), ['Plex', 'Jellyfin']);
    assert.equal(fs.readFileSync(path.join(t.configDir, 'services.yaml'), 'utf8'), '- Media: !include media.yaml\n', 'the include stays');
    assert.equal((await get(`/${encodeURIComponent('../settings.yaml')}`)).status, 404);
  } finally {
    await t.close();
  }
});

test('settings page layout: the groups the dashboard has, saved in a new order, and the page follows', async () => {
  const t = await startApp({
    'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\nlayout:\n  Media:\n    columns: 2\n`,
    'services.yaml': '- Infra:\n    - Router:\n        href: http://router.lan\n- Media:\n    - Plex:\n        href: http://plex.lan\n',
    'bookmarks.yaml': '- Dev:\n    - GitHub:\n        - href: https://github.com\n',
  });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  try {
    const read = await (await fetch(`${t.base}/api/settings`, { headers: auth })).json();
    assert.deepEqual(read.layout.groups.map((g) => [g.name, g.kind]), [['Media', 'services'], ['Infra', 'services'], ['Dev', 'bookmarks']]);
    const [media, infra, dev] = read.layout.groups;
    const saved = await (await fetch(`${t.base}/api/settings/layout`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify({ groups: [infra, { ...media, style: 'row' }, dev] }) })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(t.app.layout.groups.map((g) => [g.name, g.layout.style]), [['Infra', undefined], ['Media', 'row']]);
    assert.equal((await fetch(`${t.base}/api/settings/layout`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify({ groups: [{ name: 'X', columns: 'many' }] }) })).status, 400);
  } finally {
    await t.close();
  }
});

test('settings page plugins: a package added from the page is installed, a bad source refused', async () => {
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n` });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const post = (entries) => fetch(`${t.base}/api/settings/plugins`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify({ entries }) });
  try {
    const before = await (await fetch(`${t.base}/api/settings`, { headers: auth })).json();
    assert.deepEqual(before.plugins.entries, []);
    const saved = await (await post([{ kind: 'path', value: path.resolve('examples/widget-template'), subdir: '', only: '' }])).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.plugins.entries.length, 1);
    assert.ok(saved.plugins.packages.some((p) => p.name === 'widget-template'), JSON.stringify(saved.plugins.packages));
    assert.deepEqual(saved.plugins.errors, []);
    assert.match(fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8'), /^plugins:\n {2}- path: /m);
    assert.equal((await post([{ kind: 'git', value: 'ftp://nope', subdir: '', only: '' }])).status, 400);
  } finally {
    await t.close();
  }
});

test('settings page services: the tree read and saved, the dashboard follows; stale and broken saves refused', async () => {
  const t = await startApp({
    'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n`,
    'services.yaml': '# mine\n- Infra:\n    - Router:\n        href: http://router.lan\n',
  });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const post = (body) => fetch(`${t.base}/api/settings/services`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify(body) });
  try {
    const read = await (await fetch(`${t.base}/api/settings/services`, { headers: auth })).json();
    assert.deepEqual(read.items.map((g) => [g.name, g.items.map((s) => s.name)]), [['Infra', ['Router']]]);
    read.items[0].items[0].fields.description = 'Gateway';
    read.items[0].items.push({ kind: 'service', id: null, name: 'Switch', fields: { href: 'http://switch.lan' } });
    const saved = await (await post({ items: read.items, hash: read.hash })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(t.app.layout.groups[0].services.map((s) => [s.name, s.description ?? null]), [['Router', 'Gateway'], ['Switch', null]]);
    assert.match(fs.readFileSync(path.join(t.configDir, 'services.yaml'), 'utf8'), /^# mine\n/);
    assert.equal((await post({ items: read.items, hash: read.hash })).status, 409, 'the old hash');
    const broken = await post({ items: [{ kind: 'group', id: null, name: '' , items: [] }], hash: saved.hash });
    assert.equal(broken.status, 400);
  } finally {
    await t.close();
  }
});

test('settings page widgets: the form gets the schemas, a test fills in the hidden key on the server', async () => {
  const upstream = await serve((req, res) => {
    if (req.headers.authorization !== 'Bearer literal-key-123') { res.statusCode = 401; return res.end('{}'); }
    res.end(JSON.stringify({ count: 7 }));
  });
  const t = await startApp({
    'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\nplugins:\n  - path: ${path.resolve('examples/widget-template')}\n`,
    'services.yaml': `- Apps:\n    - Counter:\n        widget:\n          type: example-counter\n          url: ${upstream.url}\n          key: literal-key-123\n`,
  });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const post = (body) => fetch(`${t.base}/api/settings/widget-test`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify(body) }).then((r) => r.json());
  try {
    const read = await (await fetch(`${t.base}/api/settings/services`, { headers: auth })).text();
    assert.ok(!read.includes('literal-key-123'));
    const { items, widgets } = JSON.parse(read);
    assert.equal(widgets.find((w) => w.id === 'example-counter').options.key.secret, true);
    const w = items[0].items[0].widgets[0];
    assert.match(w.options.key, /^__SECRET_/);
    const ok = await post({ type: w.type, options: w.options, file: 'services.yaml' });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const wrong = await post({ type: w.type, options: { ...w.options, key: 'other-key' }, file: 'services.yaml' });
    assert.equal(wrong.ok, false);
    assert.equal((await post({ type: 'nope', options: {} })).ok, false);
  } finally {
    await t.close();
    upstream.close();
  }
});

test('settings page header widgets: read with the catalog, saved, the header follows', async () => {
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n`, 'widgets.yaml': '- datetime:\n    dateStyle: full\n' });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  try {
    const read = await (await fetch(`${t.base}/api/settings/header`, { headers: auth })).json();
    assert.equal(read.widgets[0].type, 'datetime');
    assert.ok(read.catalog.some((w) => w.id === 'search'));
    const saved = await (await fetch(`${t.base}/api/settings/header`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth },
      body: JSON.stringify({ hash: read.hash, widgets: [...read.widgets, { id: null, type: 'search', options: {} }] }) })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(t.app.layout.header.map((h) => h.type), ['datetime', 'search']);
  } finally {
    await t.close();
  }
});

test('settings page bookmarks: the tree saved, the page follows', async () => {
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n`, 'bookmarks.yaml': '- Dev:\n    - GitHub:\n        - href: https://github.com\n' });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  try {
    const read = await (await fetch(`${t.base}/api/settings/bookmarks`, { headers: auth })).json();
    read.items[0].items.push({ kind: 'bookmark', id: null, name: 'Hub', fields: { href: 'https://hub.docker.com' } });
    const saved = await (await fetch(`${t.base}/api/settings/bookmarks`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify({ hash: read.hash, items: read.items }) })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(t.app.layout.bookmarks[0].bookmarks.map((b) => b.name), ['GitHub', 'Hub']);
  } finally {
    await t.close();
  }
});

test('settings page server files: docker.yaml saved and the mounted socket tested; a missing server says so', async () => {
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n`, 'kubernetes.yaml': 'mode: disabled\n' });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const post = (p, body) => fetch(`${t.base}/api/settings${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify(body) });
  try {
    const read = await (await fetch(`${t.base}/api/settings/servers/docker.yaml`, { headers: auth })).json();
    assert.deepEqual(read.entries, []);
    const saved = await (await post('/servers/docker.yaml', { hash: read.hash, entries: [{ id: null, name: 'nas', fields: { host: 'nas.lan', port: '2376' } }] })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.match(fs.readFileSync(path.join(t.configDir, 'docker.yaml'), 'utf8'), /^nas:\n {2}host: nas\.lan\n {2}port: 2376\n$/);
    assert.equal((await post('/docker-test', { name: 'other' })).status, 404);
    const kube = await (await fetch(`${t.base}/api/settings/servers/kubernetes.yaml`, { headers: auth })).json();
    assert.equal(kube.fields.mode, 'disabled');
    assert.equal((await fetch(`${t.base}/api/settings/servers/custom.yaml`, { headers: auth })).status, 404);
  } finally {
    await t.close();
  }
});

test('settings page files: custom.js made from Advanced, and the page loads it', async () => {
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n` });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  try {
    const read = await (await fetch(`${t.base}/api/settings/files/custom.js`, { headers: auth })).json();
    assert.deepEqual([read.ok, read.exists, read.text], [true, false, '']);
    const saved = await (await fetch(`${t.base}/api/settings/files/custom.js`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify({ text: 'console.log("hi")\n', hash: read.hash }) })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.match(await (await t.get('/')).text(), /custom\.js/);
  } finally {
    await t.close();
  }
});

test('settings page import: homepage files checked, then written all or none; the admin password stays', async () => {
  const password = hashPassword('Sesam-123', { N: 1024 });
  const t = await startApp({ 'settings.yaml': `title: Mine\nadminPassword: "${password}"\nallowedHosts: [dash.lan]\n`, 'services.yaml': '- Old:\n    - A:\n        href: http://a.lan\n' });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const post = (p, files) => fetch(`${t.base}/api/settings${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify({ files }) });
  const files = { 'settings.yaml': 'title: From homepage\n', 'services.yaml': '- Media:\n    - Plex:\n        href: http://plex.lan\n', 'other.txt': 'x' };
  try {
    const check = await (await post('/import/check', files)).json();
    assert.deepEqual([check.ok, check.services.length, check.replaces], [true, 1, ['settings.yaml', 'services.yaml']]);
    assert.equal((await post('/import', { ...files, 'services.yaml': 'just: a map\n' })).status, 400, 'a broken file: nothing written');
    assert.match(fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8'), /title: Mine/);
    const done = await (await post('/import', files)).json();
    assert.deepEqual(done, { ok: true, files: ['settings.yaml', 'services.yaml'] });
    const settings = fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8');
    assert.match(settings, /title: From homepage/);
    assert.ok(settings.includes(password), 'the admin password stays');
    assert.match(settings, /allowedHosts: \[ ?dash\.lan ?\]/);
    assert.deepEqual(t.app.layout.groups.map((g) => g.name), ['Media']);
    assert.equal((await post('/import', { 'x.yaml': 'a' })).status, 400);
  } finally {
    await t.close();
  }
});

test('settings page icons: a name resolved for the preview; the local files and the icons in use suggested', async () => {
  const t = await startApp({
    'settings.yaml': `adminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\nlayout:\n  Media:\n    icon: mdi-movie\n`,
    'services.yaml': '- Media:\n    - Plex:\n        href: http://plex.lan\n        icon: plex.svg\n',
    'icons/lab.png': 'x',
    'icons/apps/wiki.svg': '<svg/>',
    'icons/notes.txt': 'x',
  });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  try {
    const one = await (await fetch(`${t.base}/api/settings/icon?name=plex.svg`, { headers: auth })).json();
    assert.match(one.url, /\/svg\/plex\.svg$/);
    assert.equal((await (await fetch(`${t.base}/api/settings/icon?name=${encodeURIComponent('no such!')}`, { headers: auth })).json()).url, null);
    const list = await (await fetch(`${t.base}/api/settings/icons`, { headers: auth })).json();
    assert.deepEqual(list.local, ['/icons/apps/wiki.svg', '/icons/lab.png']);
    assert.deepEqual(list.used, ['mdi-movie', 'plex.svg']);
    assert.equal((await fetch(`${t.base}/api/settings/icons`, { headers: { 'x-forwarded-for': '203.0.113.7' } })).status, 401);
  } finally {
    await t.close();
  }
});

test('settings page files: the admin password stays out of reach through an included file, and a broken settings.yaml is a 400', async () => {
  const password = hashPassword('Sesam-123', { N: 1024 });
  const t = await startApp({ 'settings.yaml': '!include base.yaml\n', 'base.yaml': `title: Lab\nadminPassword: "${password}"\n` });
  const auth = { 'x-dashboard-password': 'Sesam-123' };
  const get = (p) => fetch(`${t.base}/api/settings/files${p}`, { headers: auth }).then((r) => r.json());
  const post = (p, body) => fetch(`${t.base}/api/settings/files${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...auth }, body: JSON.stringify(body) });
  try {
    const base = await get('/base.yaml');
    const other = hashPassword('Other-456', { N: 1024 });
    assert.equal((await post('/base.yaml', { text: base.text.replace(/adminPassword: .*/, `adminPassword: "${other}"`), hash: base.hash })).status, 400);
    assert.equal((await post('/base.yaml', { text: base.text.replace('title: Lab', 'title: Home'), hash: base.hash })).status, 200, 'the rest of the file can change');
    const root = await get('/settings.yaml');
    const broken = await post('/settings.yaml', { text: 'title: [Lab\n', hash: root.hash });
    assert.equal(broken.status, 400);
    assert.match((await broken.json()).errors[0].file, /settings\.yaml/);
  } finally {
    await t.close();
  }
});

test('settings page: a form of settings.yaml made on an older version of the file is refused, not written over it', async () => {
  const t = await startApp({ 'settings.yaml': `title: Lab\nadminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n` });
  const headers = { 'content-type': 'application/json', 'x-requested-with': 'dashboard', 'x-dashboard-password': 'Sesam-123' };
  const post = (p, body) => fetch(`${t.base}/api/settings${p}`, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    const opened = await (await fetch(`${t.base}/api/settings`, { headers })).json();
    fs.writeFileSync(path.join(t.configDir, 'settings.yaml'), fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8').replace('title: Lab', 'title: Changed by hand'));
    for (const [p, body] of [['', { values: { ...opened.values, title: 'Lab' } }], ['/layout', { groups: opened.layout.groups }], ['/plugins', { entries: opened.plugins.entries }]]) {
      assert.equal((await post(p, { ...body, hash: opened.hash })).status, 409, p || 'general');
    }
    assert.match(fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8'), /title: Changed by hand/);
  } finally {
    await t.close();
  }
});

test('the fonts come from the dashboard itself, also before a login', async () => {
  const t = await startApp({ 'settings.yaml': `login: true\nadminPassword: "${hashPassword('Sesam-123', { N: 1024 })}"\n` });
  try {
    const css = await t.get('/fonts/manrope.css', { headers: { 'x-forwarded-for': '203.0.113.7' } });
    assert.equal(css.status, 200, 'the login page needs it');
    const latin = /url\((manrope-latin\.woff2)\)/.exec(await css.text())[1];
    const font = await t.get(`/fonts/${latin}`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    assert.equal((await t.get('/fonts/..%2Fsettings.html')).status, 404);
    assert.doesNotMatch(css.headers.get('content-security-policy') ?? (await t.get('/login')).headers.get('content-security-policy'), /googleapis|gstatic/);
  } finally {
    await t.close();
  }
});

test('onboarding: the wizard answers any host name (it becomes the first allowed host); the rest keeps the host check', async () => {
  const t = await startApp({ '.onboarding': '' });
  const ask = (p, host, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request(`${t.base}${p}`, { headers: { host, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    r.on('error', reject);
    r.end();
  });
  try {
    t.app.onboarding.announce('http://x');
    assert.equal((await ask('/setup', 'dash.example.com')).status, 200, 'the page');
    assert.equal((await ask('/common.js', 'dash.example.com')).status, 200, 'its scripts');
    assert.equal(JSON.parse((await ask('/api/onboarding/state', 'dash.example.com')).body).allowed, false, 'the code is still needed');
    assert.equal((await ask('/api/onboarding/status', 'dash.example.com')).status, 401);
    assert.equal((await ask('/api/layout', 'dash.example.com')).status, 403, 'the dashboard itself keeps the host check');
    // with the code: the name it was opened by, for the security step
    const coded = await fetch(`${t.base}/api/onboarding/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard' }, body: JSON.stringify({ code: t.app.onboarding.code }) });
    const cookie = coded.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(JSON.parse((await ask('/api/onboarding/status', 'dash.example.com:3000', { cookie })).body), { host: 'dash.example.com', isAddress: false, minPassword: 8 });
  } finally {
    await t.close();
  }
  // without the wizard, the host check is back for its addresses too
  const done = await startApp({});
  try {
    const status = await new Promise((resolve) => http.get(`${done.base}/setup`, { headers: { host: 'dash.example.com' } }, (res) => { res.resume(); resolve(res.statusCode); }));
    assert.equal(status, 403);
  } finally {
    await done.close();
  }
});

test('forgot the admin password: a one-time code in the log, on request, sets a new one; the old one ends', async () => {
  const hash = hashPassword('Oud-Wachtwoord-1', { N: 1024 });
  const t = await startApp({ 'settings.yaml': `adminPassword: "${hash}"\nlogin: true\n` });
  const outside = { 'x-forwarded-for': '203.0.113.7' };
  const post = (p, body, headers = {}) => fetch(`${t.base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'dashboard', ...outside, ...headers }, body: JSON.stringify(body ?? {}) });
  try {
    assert.equal(t.app.reset.code, null, 'no code until one is asked for');
    const asked = await post('/api/password-reset/request');
    assert.equal(asked.status, 200, 'open, also with the login page on');
    const code = t.app.reset.code;
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await post('/api/password-reset/request');
    assert.equal(t.app.reset.code, code, 'asked again while it is valid: the same code, no new line in the log');
    assert.equal((await fetch(`${t.base}/api/password-reset`, { method: 'POST', headers: { 'content-type': 'application/json', ...outside }, body: '{}' })).status, 403, 'the header keeps other sites out');
    assert.equal((await post('/api/password-reset', { code: 'NOPE-NOPE', next: 'Nieuw-Wachtwoord-1' })).status, 401);
    assert.equal((await post('/api/password-reset', { code, next: 'kort' })).status, 400);
    assert.equal(t.app.reset.code, code, 'a refused password does not use the code up');
    assert.equal((await post('/api/password-reset', { code: code.toLowerCase(), next: 'Nieuw-Wachtwoord-1' })).status, 200);
    assert.ok(!fs.readFileSync(path.join(t.configDir, 'settings.yaml'), 'utf8').includes(hash), 'a new hash in settings.yaml');
    assert.equal((await post('/api/password-reset', { code, next: 'Ander-Wachtwoord-2' })).status, 401, 'used once');
    assert.equal((await post('/api/login', { password: 'Oud-Wachtwoord-1' })).status, 401, 'the old one ends');
    assert.equal((await post('/api/login', { password: 'Nieuw-Wachtwoord-1' })).status, 200);
  } finally {
    await t.close();
  }
  // no admin password yet: the setup code is for that
  const none = await startApp({});
  try {
    const r = await fetch(`${none.base}/api/password-reset/request`, { method: 'POST', headers: { 'x-requested-with': 'dashboard' } });
    assert.deepEqual([r.status, (await r.json()).needsSetup], [404, true]);
  } finally {
    await none.close();
  }
});
