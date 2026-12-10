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
// restarts services under the probes. Run first, it leaves stamps that hold it off for a day.
export const settleApt = 'systemctl start apt-daily.service apt-daily-upgrade.service';

export const dropReach = `systemctl stop puni-test-reach.timer 2>/dev/null; systemctl reset-failed puni-test-reach.service 2>/dev/null; rm -rf ${reachDirectory} && test ! -e ${reachDirectory}`;
