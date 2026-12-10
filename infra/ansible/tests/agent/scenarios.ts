#!/usr/bin/env bun
import { homedir } from 'node:os';
import { join } from 'node:path';

const usage = 'usage: bun scenarios.ts VM tunnel CHANGE_ID, or VM removal CHANGE_ID OPERATOR';

/** Check rollback after a tunnel activation or removal of an operator on a test agent VM. */
async function run(): Promise<number> {
  const [, , vm = '', scenario, id = '', operator = ''] = Bun.argv;
  if (!/^t\d+agent\d+$/u.test(vm)) {
    console.error(`scenarios.ts runs on a test agent VM only, named like t1agent1; got '${vm}'`);
    return 2;
  }
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/u.test(id) ||
    (scenario !== 'tunnel' && (scenario !== 'removal' || !/^[a-z][a-z0-9_-]*$/u.test(operator)))
  ) {
    console.error(usage);
    return 2;
  }
  const cache = Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache');
  const config = join(cache, 'puni/test-vms/ssh_config');
  let failures = 0;
  const root = (command: string) =>
    Bun.spawnSync([
      'ssh',
      '-F',
      config,
      '-o',
      'ControlMaster=no',
      '-o',
      'ControlPath=none',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-l',
      'root',
      vm,
      command,
    ]);
  const passes = (command: string) => root(command).exitCode === 0;
  function check(label: string, passed: boolean): void {
    if (passed) console.log(`  ok: ${label}`);
    else {
      console.log(`  FAILED: ${label}`);
      failures += 1;
    }
  }

  async function waitForRevert(): Promise<void> {
    while (passes('test -e /var/lib/puni/guard/marker')) await Bun.sleep(5000);
    let reached = passes('true');
    for (let attempt = 1; !reached && attempt < 24; attempt += 1) {
      await Bun.sleep(5000);
      reached = passes('true');
    }
    check('the host answers SSH after the timer', reached);
    check(
      'its outcome is reverted',
      passes(`grep -qx reverted /var/lib/puni/guard/outcomes/${id}`),
    );
  }

  const waiting = `test "$(head -n 1 /var/lib/puni/guard/marker)" = '${id}'`;
  if (scenario === 'tunnel') {
    console.log(
      'A first tunnel-up apply whose controller was killed: the host answers SSH after the timer',
    );
    check(
      `the change ${id} waits, with the tunnel up`,
      passes(`${waiting} && systemctl is-active --quiet wg-quick@wg0.service`),
    );
    check(
      'there were no WireGuard settings before it',
      passes(`grep -qx /etc/wireguard/wg0.conf /var/lib/puni/guard/saved/${id}/absent`),
    );
    await waitForRevert();
    check(
      'the tunnel is down',
      passes(
        '! systemctl is-active --quiet wg-quick@wg0.service && ! ip link show wg0 >/dev/null 2>&1',
      ),
    );
    check(
      'the tunnel no longer starts at boot',
      passes('! systemctl is-enabled --quiet wg-quick@wg0.service'),
    );
    check('its settings are gone, as before', passes('! test -e /etc/wireguard/wg0.conf'));
    check(
      "wg-quick's routing rules are gone, IPv4 and IPv6",
      passes(
        '! ip rule show | grep -qE "lookup 51820|suppress_prefixlength" && ! ip -6 rule show | grep -qE "lookup 51820|suppress_prefixlength"',
      ),
    );
    check('no route is left in its table', passes('! ip route show table all | grep -q "dev wg0"'));
    check(
      'the marking that kept SSH out of the tunnel is gone with it, as it was before',
      passes('! nft list table inet puni-agent-tunnel 2>/dev/null | grep -q "chain leaving"'),
    );
  } else {
    console.log(
      `An apply that took ${operator} off the list, whose controller was killed: their access is back after the timer`,
    );
    const account = root(`getent passwd ${operator}`);
    const home = account.stdout.toString().split(':')[5];
    if (account.exitCode !== 0 || !home || !home.startsWith('/')) {
      throw new Error(`getent did not give a home directory for ${operator}`);
    }
    const keys = `'${`${home}/.ssh/authorized_keys`.replaceAll("'", "'\\''")}'`;
    const sudo = `/etc/sudoers.d/puni-${operator}`;
    check(
      `the change ${id} waits, with ${operator}'s sudo and keys gone`,
      passes(`${waiting} && ! test -e ${sudo} && ! test -e ${keys}`),
    );
    await waitForRevert();
    check(`${operator}'s sudo is back`, passes(`test -s ${sudo}`));
    check(`${operator}'s keys are back`, passes(`test -s ${keys}`));
  }
  console.log(failures > 0 ? `${String(failures)} check(s) failed` : 'every case passed');
  return failures > 0 ? 1 : 0;
}

try {
  process.exitCode = await run();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
