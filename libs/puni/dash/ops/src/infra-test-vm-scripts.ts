// How long a batch's breaks and repair may take before the VM puts SSH back itself.
export const reachDelay = 900;

const reachDirectory = '/var/lib/puni-test';

/** Keeps SSH's settings and root's keys, and arms a VM timer that puts them back unless stopped. */
export const keepReach = [
  `set -e; install -d -m 0700 ${reachDirectory}`,
  `tar -C / -cpf ${reachDirectory}/reach.tar etc/ssh root/.ssh`,
  `systemd-run --quiet --unit=puni-test-reach --on-active=${String(reachDelay)} /bin/sh -c 'rm -rf /etc/ssh /root/.ssh && tar -C / -xpf ${reachDirectory}/reach.tar && systemctl try-restart ssh.service'`,
].join('; ');

// The VM masks the daily apt timers at boot (its user-data); an apt run they started before that
// still holds dpkg's lock, so the test waits, up to half an hour, for none to be running.
export const settleApt = [
  `units='apt-daily.service apt-daily-upgrade.service'`,
  `for try in $(seq 360); do`,
  `  busy=$(systemctl list-jobs --no-legend 2>/dev/null | grep -c apt-daily || true)`,
  `  states=$(systemctl show --property=ActiveState --value $units 2>/dev/null | sort -u | tr -d '\\n') || states=unread`,
  `  if [ "$busy" = 0 ] && echo "$states" | grep -qxE '(inactive|failed)+'; then exit 0; fi`,
  `  sleep 5`,
  `done`,
  `echo 'an apt run still held dpkg after 30 minutes' >&2; exit 1`,
].join('\n');

export const dropReach = `systemctl stop puni-test-reach.timer 2>/dev/null; systemctl reset-failed puni-test-reach.service 2>/dev/null; rm -rf ${reachDirectory} && test ! -e ${reachDirectory}`;
