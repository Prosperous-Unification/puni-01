import { expect, test } from 'bun:test';
import { parse } from 'yaml';

// eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
const loadKubeconfig = () => import('./kubeconfig');

/** Stands for the credentials a real kubeconfig holds; no error may repeat it. */
const standIn = 'c3RhbmQtaW4';

/** The shape k3s writes to /etc/rancher/k3s/k3s.yaml. */
const k3sKubeconfig = `apiVersion: v1
clusters:
- cluster:
    certificate-authority-data: ${standIn}
    server: https://127.0.0.1:6443
  name: default
contexts:
- context:
    cluster: default
    user: default
  name: default
current-context: default
kind: Config
preferences: {}
users:
- name: default
  user:
    client-certificate-data: ${standIn}
    client-key-data: ${standIn}
`;

test('[p20] kubeconfig: every server points at the local port and default is renamed to the node', async () => {
  const { rewriteKubeconfig } = await loadKubeconfig();
  const rewritten = rewriteKubeconfig(k3sKubeconfig, { port: 20000, name: 'm1plat1' });
  if (!('text' in rewritten)) throw new Error(rewritten.problem);
  expect(parse(rewritten.text)).toEqual({
    apiVersion: 'v1',
    clusters: [
      {
        cluster: { 'certificate-authority-data': standIn, server: 'https://127.0.0.1:20000' },
        name: 'm1plat1',
      },
    ],
    contexts: [{ context: { cluster: 'm1plat1', user: 'm1plat1' }, name: 'm1plat1' }],
    'current-context': 'm1plat1',
    kind: 'Config',
    preferences: {},
    users: [
      {
        name: 'm1plat1',
        user: { 'client-certificate-data': standIn, 'client-key-data': standIn },
      },
    ],
  });
});

test('[p20] kubeconfig: an unreadable kubeconfig is refused without its content', async () => {
  const { rewriteKubeconfig } = await loadKubeconfig();
  const refusals = [
    `clusters: [${standIn}\n  - : {`,
    `- ${standIn}\n`,
    k3sKubeconfig.replace('users:', 'people:'),
    k3sKubeconfig.replace(/- cluster:\n.*\n.*\n/u, `- cluster: ${standIn}\n`),
    k3sKubeconfig.replace('name: default\ncurrent-context', 'name: other\ncurrent-context'),
  ].map((text) => rewriteKubeconfig(text, { port: 20000, name: 'm1plat1' }));
  expect(refusals).toEqual([
    { problem: 'the kubeconfig is not YAML' },
    { problem: 'the kubeconfig is not a mapping' },
    { problem: 'the kubeconfig has no users list' },
    { problem: 'the kubeconfig has a cluster entry with no cluster mapping' },
    { problem: 'the kubeconfig has no context default' },
  ]);
  expect(JSON.stringify(refusals)).not.toContain(standIn);
});

test('[p20] kubeconfig: the renamed current context resolves to its cluster and user', async () => {
  const { rewriteKubeconfig } = await loadKubeconfig();
  const twoContexts = k3sKubeconfig.replace(
    'current-context: default',
    `- context:\n    cluster: default\n    user: admin\n  name: admin\ncurrent-context: admin`,
  );
  const rewritten = rewriteKubeconfig(twoContexts, { port: 20000, name: 'm1plat1' });
  if (!('text' in rewritten)) throw new Error(rewritten.problem);
  const config: unknown = parse(rewritten.text);
  expect(config).toMatchObject({
    contexts: [
      { context: { cluster: 'm1plat1', user: 'm1plat1' }, name: 'm1plat1' },
      { context: { cluster: 'm1plat1', user: 'admin' }, name: 'admin' },
    ],
    'current-context': 'm1plat1',
  });
  const dangling = k3sKubeconfig.replace(
    '    user: default\n  name: default',
    '    user: nobody\n  name: default',
  );
  const crowded = k3sKubeconfig.replace('users:\n', 'users:\n- name: m1plat1\n  user: {}\n');
  expect(
    [dangling, crowded].map((text) => rewriteKubeconfig(text, { port: 20000, name: 'm1plat1' })),
  ).toEqual([
    { problem: 'the context m1plat1 names a cluster or user the kubeconfig does not hold' },
    { problem: 'the kubeconfig would name two of its users m1plat1' },
  ]);
});

test('[p20] kubeconfig: sudo asking for a password and a missing file are named with their fixes', async () => {
  const { readKubeconfigFailure } = await loadKubeconfig();
  expect([
    readKubeconfigFailure(1, 'sudo: a password is required\n'),
    readKubeconfigFailure(
      1,
      'sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\n',
    ),
    readKubeconfigFailure(1, 'cat: /etc/rancher/k3s/k3s.yaml: No such file or directory\n'),
    readKubeconfigFailure(
      255,
      'ssh: connect to host 192.0.2.1 port 22: Connection timed out\nmore\n',
    ),
    readKubeconfigFailure(null, ''),
  ]).toEqual([
    {
      problem: "sudo on the node asks for the SSH user's password",
      fix: 'give the SSH user passwordless sudo on the node, which converge, asking for no password, needs too',
    },
    {
      problem: "sudo on the node asks for the SSH user's password",
      fix: 'give the SSH user passwordless sudo on the node, which converge, asking for no password, needs too',
    },
    {
      problem: 'the node has no k3s kubeconfig, so it runs no k3s server',
      fix: 'name a node that holds the k3s-server role',
    },
    {
      problem:
        'reading the kubeconfig exited 255: ssh: connect to host 192.0.2.1 port 22: Connection timed out',
    },
    { problem: 'reading the kubeconfig was stopped by a signal with no message' },
  ]);
});
