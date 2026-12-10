// How long a batch's breaks and repair may take before the VM puts SSH back itself.
export const reachDelay = 900;

const reachDirectory = '/var/lib/puni-test';

/** Keeps SSH's settings and root's keys, and arms a VM timer that puts them back unless stopped. */
export const keepReach = [
  `set -e; install -d -m 0700 ${reachDirectory}`,
  `tar -C / -cpf ${reachDirectory}/reach.tar etc/ssh root/.ssh`,
  `systemd-run --quiet --unit=puni-test-reach --on-active=${String(reachDelay)} /bin/sh -c 'rm -rf /etc/ssh /root/.ssh && tar -C / -xpf ${reachDirectory}/reach.tar && systemctl try-restart ssh.service'`,
].join('; ');

// The image's daily upgrade otherwise starts mid-test when its timer fires, holds dpkg's lock and
// restarts services under the probes. It runs first, and its timers stop till the VM boots again.
// Not `systemctl start` waiting on them: an upgrade of systemd re-executes it and drops the client.
// It polls for half an hour at most, a state it cannot read counting as busy.
export const settleApt = [
  `units='apt-daily.service apt-daily-upgrade.service'`,
  `systemctl stop apt-daily.timer apt-daily-upgrade.timer || exit 1`,
  `systemctl start --no-block $units || exit 1`,
  `for try in $(seq 360); do`,
  `  busy=$(systemctl list-jobs --no-legend 2>/dev/null | grep -c apt-daily || true)`,
  `  states=$(systemctl show --property=ActiveState --value $units 2>/dev/null | sort -u | tr -d '\\n') || states=unread`,
  `  if [ "$busy" = 0 ] && echo "$states" | grep -qxE '(inactive|failed)+'; then`,
  `    results=$(systemctl show --property=Result --value $units | sort -u | tr -d '\\n')`,
  `    [ "$results" = success ] && exit 0`,
  `    echo "the daily apt units ended: $results" >&2; exit 1`,
  `  fi`,
  `  sleep 5`,
  `done`,
  `echo 'the daily apt units still ran after 30 minutes' >&2; exit 1`,
].join('\n');

export const dropReach = `systemctl stop puni-test-reach.timer 2>/dev/null; systemctl reset-failed puni-test-reach.service 2>/dev/null; rm -rf ${reachDirectory} && test ! -e ${reachDirectory}`;
