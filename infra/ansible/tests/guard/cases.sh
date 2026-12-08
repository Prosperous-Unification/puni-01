#!/usr/bin/env bash
# The lockout cases of the guard role, run against a disposable test VM. They change SSH and the
# firewall on it, reboot it and wait out revert timers, so never point this at a real server.
#
# Usage: cases.sh VM [CASE...]   (all cases when none is named)
#
# The VM must come from `puni dash ops vm up` (a bast name), have been converged with the bast
# playbook with bastion_forward_to ["127.0.0.1:22"] and a jump key whose private half is
# jump_ed25519 in the test VMs' directory, and let root log in with the VMs' key. Each case stages
# a harmless SSH drop-in and a firewall table, or a change that cuts the jump user's forwarding,
# and checks that what should be undone is undone and what should stay stays.
set -euo pipefail
vm=${1:?usage: cases.sh VM [CASE...]}
shift
[[ $vm =~ ^t[0-9]+bast[0-9]+$ ]] || {
  echo "cases.sh runs on a test bastion VM only, named like t1bast1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
here=$(cd "$(dirname "$0")" && pwd)
confirm=${PUNI_CONFIRM:-$here/../../controller/confirm}
run=$(date +%s)
fresh=(-F "$vms/ssh_config" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=10)
export PUNI_SSH_ARGS="-F $vms/ssh_config -i $vms/jump_ed25519"
next=/var/lib/puni/guard/next
drop_in=/etc/ssh/sshd_config.d/90-guard-test.conf
table=/etc/puni/nftables.d/90-guard-test.nft
jump_conf=/etc/ssh/sshd_config.d/20-puni-jump.conf

root() { ssh "${fresh[@]}" -l root "$vm" "$@"; }
failures=0
check() {
  local what=$1
  shift
  if "$@"; then echo "  ok: $what"; else
    echo "  FAILED: $what"
    failures=$((failures + 1))
  fi
}

# A harmless change: an SSH drop-in and a firewall table, both new.
stage_harmless() {
  root "printf 'MaxAuthTries 5\n' >$next$drop_in && printf 'table inet puni-guard-test {\n}\n' >$next$table"
}
changed_live() { root "test -e $drop_in && nft list table inet puni-guard-test >/dev/null 2>&1"; }
reverted_live() { root "test ! -e $drop_in && ! nft list table inet puni-guard-test >/dev/null 2>&1"; }
no_marker() { root 'test ! -e /var/lib/puni/guard/marker'; }
disarmed() {
  root "! systemctl is-enabled --quiet puni-guard-boot.service && test -z \"\$(systemctl list-units --plain --no-legend 'puni-guard-revert-*.timer')\""
}
logged() { root "grep -q ' $1\$' /var/lib/puni/guard/log"; }
# Puts the VM back as the bast playbook left it: no test files staged or live, nothing waiting.
clean() {
  root "rm -f $next$drop_in $next$table $drop_in $table /var/lib/puni/guard/marker
        systemctl stop 'puni-guard-revert-*.timer' 2>/dev/null; systemctl disable --quiet puni-guard-boot.service
        nft destroy table inet puni-guard-test; systemctl reload ssh.service" >/dev/null 2>&1 || true
  [ ! -e "$vms/guard-test-jump.conf" ] || {
    root "cat >$next$jump_conf" <"$vms/guard-test-jump.conf"
    root "cp -p $next$jump_conf $jump_conf && systemctl reload ssh.service"
    rm -f "$vms/guard-test-jump.conf"
  }
}
wait_for_ssh() {
  local tries=0
  until root true 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || return 1
    sleep 5
  done
}

case_killed_before_login() {
  echo 'A controller killed before its fresh login: the timer reverts the change'
  stage_harmless
  root "puni-guard change killed1-$run 10" >/dev/null
  check 'the change is live before the timer ends' changed_live
  sleep 18
  check 'the change is undone and the firewall reloaded' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'the log says the timer reverted it' logged "reverted killed1-$run"
}

case_reboot_before_login() {
  echo 'A reboot before the fresh login: the boot unit reverts the change before SSH and the firewall start'
  stage_harmless
  root "puni-guard change reboot1-$run 600" >/dev/null
  check 'the change is live before the reboot' changed_live
  root 'systemctl reboot' || true
  sleep 15
  check 'the VM answers SSH after the reboot' wait_for_ssh
  check 'the change is undone' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'the log says it was reverted' logged "reverted reboot1-$run"
}

case_confirm_changes_nothing() {
  echo 'A confirmation with nothing waiting leaves no boot unit enabled'
  root 'systemctl enable --quiet puni-guard-boot.service'
  local said
  said=$("$confirm" "$vm" root noop1-$run)
  check "confirm says nothing was changed ($said)" test "$said" = 'nothing to confirm: the play changed neither SSH nor the firewall'
  check 'the boot unit and timer are off' disarmed
  echo 'A confirmed change leaves no boot unit enabled and no timer'
  stage_harmless
  root "puni-guard change confirmed1-$run 60" >/dev/null
  said=$("$confirm" "$vm" root confirmed1-$run)
  check "confirm keeps the change ($said)" changed_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
}

case_killed_after_arming() {
  echo 'A controller killed between arming and the marker: the host takes the next change'
  stage_harmless
  root "PUNI_GUARD_PAUSE_AT=armed PUNI_GUARD_PAUSE_SECONDS=5 puni-guard change armed1-$run 10" >/dev/null 2>&1 &
  local client=$!
  sleep 2
  kill "$client" 2>/dev/null || true
  wait "$client" 2>/dev/null || true
  sleep 20
  check 'the change the dead controller started is undone' reverted_live
  check 'no marker is left' no_marker
  root "puni-guard change armed2-$run 60" >/dev/null
  check 'the next change is taken' changed_live
  "$confirm" "$vm" root armed2-$run >/dev/null
  check 'and confirmed' no_marker
  clean
  echo 'The operation itself killed between arming and the marker: the host takes the next change'
  stage_harmless
  root "PUNI_GUARD_PAUSE_AT=armed PUNI_GUARD_PAUSE_SECONDS=30 puni-guard change armed3-$run 60" >/dev/null 2>&1 &
  client=$!
  sleep 3
  root "pkill -KILL -f 'puni-guard change armed3-$run'" || true
  wait "$client" 2>/dev/null || true
  check 'no marker is left' no_marker
  check 'nothing changed' reverted_live
  root "puni-guard change armed4-$run 60" >/dev/null
  check 'the next change is taken' changed_live
  "$confirm" "$vm" root armed4-$run >/dev/null
  check 'and confirmed, with no timer of the killed one left' disarmed
}

timer_during() {
  local point=$1 id=$2
  stage_harmless
  root "PUNI_GUARD_PAUSE_AT=$point PUNI_GUARD_PAUSE_SECONDS=15 puni-guard change $id 5" >/dev/null
  sleep 5
  check 'the change is undone once the operation lets go of the lock' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'the log says it was reverted after it was made' \
    root "grep -E ' (changed|reverted) $id\$' /var/lib/puni/guard/log | awk '{print \$2}' | paste -sd, | grep -qx 'changed,reverted'"
}

case_timer_before_marker() {
  echo 'The timer runs out before the marker is written: the old settings come back, the marker is cleared'
  timer_during armed early1-$run
}

case_timer_before_change() {
  echo 'The timer runs out between the marker and the change: the old settings come back, the marker is cleared'
  timer_during marked early2-$run
}

case_forward_lost() {
  echo "A change that keeps root's login but loses the bastion's forwarding is reverted at once"
  root "cat $next$jump_conf" >"$vms/guard-test-jump.conf"
  root "sed -i 's/AllowTcpForwarding local/AllowTcpForwarding no/' $next$jump_conf"
  root "puni-guard change forward1-$run 120 'jump 127.0.0.1:22'" >/dev/null
  local said status=0
  said=$("$confirm" "$vm" root forward1-$run) || status=$?
  check "confirm fails, naming the forward ($said)" test "$status" -ne 0 -a -n "$(grep -o "forward to 127.0.0.1:22" <<<"$said")"
  check 'the old jump settings are live again' root "grep -q 'AllowTcpForwarding local' $jump_conf"
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'the forward works again' bash -c "(sleep 5 | ssh ${PUNI_SSH_ARGS} -o ControlPath=none -l jump -W 127.0.0.1:22 $vm 2>/dev/null) | head -c 7 | grep -qx SSH-2.0"
}

all=(killed_before_login reboot_before_login confirm_changes_nothing killed_after_arming
  timer_before_marker timer_before_change forward_lost)
[ $# -gt 0 ] || set -- "${all[@]}"
for name in "$@"; do
  clean
  "case_$name"
  clean
done
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo 'every case passed'
