const defaultPorts: Readonly<Record<string, string>> = {
  https: '443',
  ssh: '22',
  'git+ssh': '22',
};

/**
 * `host/owner/name` in lower case, the same for the https and ssh URLs of one repository.
 * `undefined` for any other URL, a port of its own included; `www.` and `ssh.github.com` fold in.
 */
export function remoteIdentityOf(url: string): string | undefined {
  const [, scheme = '', named = '', port, whole = ''] =
    /^(https|ssh|git\+ssh):\/\/(?:[^/@]*@)?([^/:@]+)(?::(\d+))?\/(.+)$/iu.exec(url) ?? [];
  const [, shortHost = '', shortPath = ''] = /^(?:[^/:@]+@)?([^/:@]+):(.+)$/u.exec(url) ?? [];
  const isShort = scheme === '';
  const own = defaultPorts[scheme.toLowerCase()];
  const isOverHttps = own === '22' && port === '443' && named.toLowerCase() === 'ssh.github.com';
  if (!isShort && port !== undefined && port !== own && !isOverHttps) return undefined;
  const host = (isShort ? shortHost : named).toLowerCase();
  const [owner = '', name = '', ...more] = (isShort ? shortPath : whole)
    .replace(/\/$/u, '')
    .split('/');
  const bare = name.replace(/\.git$/iu, '');
  if (owner === '' || bare === '' || more.length > 0) return undefined;
  const known = isOverHttps || host === 'www.github.com' ? 'github.com' : host;
  return `${known}/${owner}/${bare}`.toLowerCase();
}
