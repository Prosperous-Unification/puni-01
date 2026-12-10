#!/usr/bin/env bun
import { testVmRoot } from '../vm-root';

const vm = Bun.argv[2] ?? '';
try {
  if (!/^t\d+bast\d+$/u.test(vm)) throw new Error('usage: bun prepare.ts TEST_BAST_VM');
  const ip = (...args: string[]) => testVmRoot(vm, ['ip', ...args]).exitCode;
  const install = (...args: string[]) => {
    const status = ip(...args);
    if (status !== 0) throw new Error(`ip ${args.join(' ')} exited ${String(status)}`);
  };

  if (ip('netns', 'add', 'privc') !== 0) install('-n', 'privc', 'link', 'show', 'lo');
  if (ip('link', 'show', 'vpriv') !== 0) {
    install('link', 'add', 'vpriv', 'type', 'veth', 'peer', 'name', 'vpeer', 'netns', 'privc');
  }
  install('addr', 'replace', '198.51.100.1/24', 'dev', 'vpriv');
  install('addr', 'replace', '2001:db8:9::1/64', 'dev', 'vpriv', 'nodad');
  install('link', 'set', 'vpriv', 'up');
  install('-n', 'privc', 'addr', 'replace', '198.51.100.2/24', 'dev', 'vpeer');
  install('-n', 'privc', 'link', 'set', 'vpeer', 'up');
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
