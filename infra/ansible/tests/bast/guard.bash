# The lockout cases of the guard role, run against a disposable test VM. They change SSH and the
# firewall on it, reboot it and wait out revert timers, so never point this at a real server.
#
# Usage: guard.ts VM [CASE...]   (all cases when none is named)
#
# The VM must come from `puni dash ops vm up` (a bast name), have been converged with the bast
# playbook with bastion_forward_to ["127.0.0.1:22"] and a jump key whose private half is
# jump_ed25519 in the test VMs' directory, and let root log in with the VMs' key. It checks each
# forward against the VM's own host key, which it writes to guard-test-known_hosts. Each case stages
# a change under an id of its own (`puni-guard stage`), makes it with `puni-guard change` as the
# play would, and checks that what should be undone is undone and what should stay stays.
set -euo pipefail
vm=${1:?usage: guard.ts VM [CASE...]}
shift
[[ $vm =~ ^t[0-9]+bast[0-9]+$ ]] || {
  echo "guard.ts runs on a test bastion VM only, named like t1bast1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
here=$(cd "$(dirname "$0")" && pwd)
confirm=${PUNI_CONFIRM:-$here/../../controller/confirm.ts}
run=$(date +%s)
fresh=(-F "$vms/ssh_config" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=10)
known=$vms/guard-test-known_hosts
export PUNI_SSH_ARGS="-F $vms/ssh_config" PUNI_KEYS=$vms PUNI_JUMP_KNOWN_HOSTS=$known
guard=/var/lib/puni/guard
# Before the roles' drop-ins, as sshd takes the first value it reads.
drop_in=/etc/ssh/sshd_config.d/05-guard-test.conf
table=/etc/puni/nftables.d/90-guard-test.nft
link=/etc/ssh/sshd_config.d/95-guard-link.conf
link_target=/etc/ssh/guard-link-target
jump_conf=/etc/ssh/sshd_config.d/20-puni-jump.conf
jump_keys=/home/jump/.ssh/authorized_keys
# A hand-written drop-in no play stages.
stray=/etc/ssh/sshd_config.d/04-guard-test.conf
# A drop-in read early, and a later one that links to it.
early=/etc/ssh/sshd_config.d/15-guard-early.conf
later=/etc/ssh/sshd_config.d/30-guard-later.conf
# Where the drop-in directory goes while /etc/ssh/sshd_config.d links to it.
linked_dir=/etc/guard-test-sshd.d
# What the bast play declares: the play user's login, the jump user's forward, and the meters
# traffic fills. Not inet filter: these changes own puni's tables alone, as a plat or agent play's.
paths=(--path='login ops' --path='jump 127.0.0.1:22'
  --dynamic-set='inet puni_bastion ssh_sources_v4' --dynamic-set='inet puni_bastion ssh_sources_v6')

root() { ssh "${fresh[@]}" -l root "$vm" "$@"; }
# The host key the forward to 127.0.0.1:22 must find: the VM's own.
write_known() { echo "127.0.0.1 $(root 'cat /etc/ssh/ssh_host_ed25519_key.pub' | cut -d' ' -f1,2)" >"$known"; }
write_known
failures=0
check() {
  local what=$1
  shift
  if "$@"; then echo "  ok: $what"; else
    echo "  FAILED: $what"
    failures=$((failures + 1))
  fi
}

# Starts the staging tree of a change, as a play's guard role does.
stage() { root "puni-guard stage $1" >/dev/null; }
# Stages a harmless change: an SSH drop-in and a firewall table, both new.
stage_harmless() {
  stage "$1"
  root "printf 'MaxAuthTries 5\n' >$guard/stage/$1$drop_in && printf 'table inet puni-guard-test {\n}\n' >$guard/stage/$1$table"
}
# Stages one SSH drop-in line.
stage_ssh() {
  stage "$1"
  root "printf '%s\n' '$2' >$guard/stage/$1$drop_in"
}
change() { root "puni-guard change $1 $2 ${paths[*]@Q}"; }
changed_live() { root "test -e $drop_in && nft list table inet puni-guard-test >/dev/null 2>&1"; }
reverted_live() { root "test ! -e $drop_in && ! nft list table inet puni-guard-test >/dev/null 2>&1"; }
no_marker() { root "test ! -e $guard/marker"; }
disarmed() {
  root "! systemctl is-enabled --quiet puni-guard-boot.service && test -z \"\$(systemctl list-units --plain --no-legend 'puni-guard-revert-*.timer')\""
}
outcome() { root "grep -qx '$2' $guard/outcomes/$1"; }
logged() { root "grep -q ' $1\$' $guard/log"; }
jump_works() {
  [ "$( (sleep 5 | ssh "${fresh[@]}" -i "$vms/jump_ed25519" -l jump -W 127.0.0.1:22 "$vm" 2>/dev/null) | head -c 7)" = SSH-2.0 ]
}
confirm_fails() {
  local said status=0
  said=$(bun "$confirm" "$vm" "$1") || status=$?
  echo "    confirm said: $said"
  [ "$status" -ne 0 ] && grep -q "$2" <<<"$said"
}
# Puts the VM back as the bast playbook left it: no test files, nothing waiting.
#
# sshd starts again, when it may not run with the files as clean leaves them, rather than reloads
# (guard takes no change while it might not).
clean() {
  root "chattr -i $drop_in 2>/dev/null; rm -f $drop_in $table $link $link_target $stray $early $later $guard/marker
        if [ -L /etc/ssh/sshd_config.d ]; then rm /etc/ssh/sshd_config.d && mv $linked_dir /etc/ssh/sshd_config.d; fi
        systemctl stop 'puni-guard-revert-*.timer' 'puni-guard-revert-*.service' 2>/dev/null
        systemctl disable --quiet puni-guard-boot.service
        nft destroy table inet puni-guard-test; nft destroy table inet puni-runtime-test
        nft destroy table inet k3s-guard-test; nft destroy table inet filter
        systemctl enable --quiet --now nftables.service" >/dev/null 2>&1 || true
  for saved in jump-conf jump-keys; do
    [ -e "$vms/guard-test-$saved" ] || continue
    local live=$jump_conf
    [ $saved = jump-conf ] || live=$jump_keys
    root "cat >$live" <"$vms/guard-test-$saved"
    rm -f "$vms/guard-test-$saved"
  done
  # Not one start more than it needs: past systemd's limit of 5 in 10 seconds sshd is not started,
  # and its socket stops listening.
  root 'puni-guard ssh-loaded >/dev/null || { systemctl reset-failed ssh.service ssh.socket; systemctl restart ssh.service; }' >/dev/null 2>&1 || true
}
# Waits until a process matching $1 (the Bun entry or its bash) sleeps at the pause of $2
# seconds, so a kill lands there however long the VM takes to start it; a fixed sleep
# missed it under load. It polls in one SSH session, so it never opens many in a row.
until_paused() {
  root "for try in \$(seq 120); do for p in \$(pgrep -f '$1'); do pgrep -P \"\$p\" -fx 'sleep $2' >/dev/null && exit 0; done; sleep 0.5; done; exit 1"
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
  stage_harmless "killed1-$run"
  change "killed1-$run" 10 >/dev/null
  check 'the change is live before the timer ends' changed_live
  sleep 18
  check 'the change is undone and the firewall reloaded' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'its outcome is reverted' outcome "killed1-$run" reverted
}

case_reboot_before_login() {
  echo 'A reboot before the fresh login: the boot unit reverts the change before SSH and the firewall start'
  root 'nft add table inet puni-runtime-test'
  stage_harmless "reboot1-$run"
  change "reboot1-$run" 600 >/dev/null
  check 'the change is live before the reboot' changed_live
  root 'systemctl reboot' || true
  sleep 15
  check 'the VM answers SSH after the reboot' wait_for_ssh
  check 'the change is undone' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'its outcome is reverted' outcome "reboot1-$run" reverted
  check 'the table loaded before the change, in no file, is loaded again' root 'nft list table inet puni-runtime-test >/dev/null'
}

case_confirm_changes_nothing() {
  echo 'A play that changes nothing, confirmed; and an id the node never saw'
  stage "noop1-$run"
  local said
  said=$(change "noop1-$run" 60)
  check "the change says unchanged ($said)" test "$said" = unchanged
  said=$(bun "$confirm" "$vm" "noop1-$run")
  check "confirm says nothing was changed ($said)" test "$said" = 'nothing to confirm: the play changed neither SSH nor the firewall'
  check 'the boot unit and timer are off' disarmed
  local status=0
  said=$(bun "$confirm" "$vm" "never1-$run") || status=$?
  check "confirm of an id the node never saw exits 3 ($said)" test "$status" -eq 3
  echo 'A confirmed change leaves no boot unit enabled and no timer, and its probes run at once'
  stage_harmless "confirmed1-$run"
  change "confirmed1-$run" 60 >/dev/null
  check 'the marker lists the play user and the forward, up' \
    root "printf 'confirmed1-$run\npath login ops\npath jump 127.0.0.1:22\n' | cmp -s - $guard/marker"
  local started=$SECONDS
  said=$(bun "$confirm" "$vm" "confirmed1-$run")
  check "confirm keeps the change within 10 seconds ($((SECONDS - started))s: $said)" test $((SECONDS - started)) -le 10
  check 'the change is live' changed_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'its outcome is kept' outcome "confirmed1-$run" kept
}

case_killed_after_arming() {
  echo 'A controller killed between arming and the marker: the host takes the next change'
  stage_harmless "armed1-$run"
  root "PUNI_GUARD_PAUSE_AT=armed PUNI_GUARD_PAUSE_SECONDS=5 puni-guard change armed1-$run 10" >/dev/null 2>&1 &
  local client=$!
  sleep 2
  kill "$client" 2>/dev/null || true
  wait "$client" 2>/dev/null || true
  sleep 20
  check 'the change the dead controller started is undone' reverted_live
  check 'no marker is left' no_marker
  stage_harmless "armed2-$run"
  change "armed2-$run" 60 >/dev/null
  check 'the next change is taken' changed_live
  bun "$confirm" "$vm" "armed2-$run" >/dev/null
  check 'and confirmed' no_marker
  clean
  echo 'The operation itself killed between arming and the marker: the host takes the next change'
  stage_harmless "armed3-$run"
  root "PUNI_GUARD_PAUSE_AT=armed PUNI_GUARD_PAUSE_SECONDS=30 puni-guard change armed3-$run 60" >/dev/null 2>&1 &
  client=$!
  until_paused "[p]uni-guard(\.bash)? change armed3-$run" 30 || echo '  (the operation never reached its pause)'
  root "pkill -KILL -f '[p]uni-guard(\.bash)? change armed3-$run'" || true
  wait "$client" 2>/dev/null || true
  check 'no marker is left' no_marker
  check 'nothing changed' reverted_live
  stage_harmless "armed4-$run"
  change "armed4-$run" 60 >/dev/null
  check 'the next change is taken' changed_live
  bun "$confirm" "$vm" "armed4-$run" >/dev/null
  check 'and confirmed, with no timer of the killed one left' disarmed
}

timer_during() {
  local point=$1 id=$2
  stage_harmless "$id"
  root "PUNI_GUARD_PAUSE_AT=$point PUNI_GUARD_PAUSE_SECONDS=15 puni-guard change $id 5" >/dev/null
  sleep 15
  check 'the change is undone once the operation lets go of the lock' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'the log says it was reverted after it was made' \
    root "grep -E ' (changed|reverted) $id\$' $guard/log | awk '{print \$2}' | paste -sd, | grep -qx 'changed,reverted'"
}

case_timer_before_marker() {
  echo 'The timer runs out before the marker is written: the old settings come back, the marker is cleared'
  timer_during armed "early1-$run"
}

case_timer_before_change() {
  echo 'The timer runs out between the marker and the change: the old settings come back, the marker is cleared'
  timer_during marked "early2-$run"
}

case_forward_lost() {
  echo "A change that keeps root's login but loses the bastion's forwarding is reverted at once"
  root "cat $jump_conf" >"$vms/guard-test-jump-conf"
  stage "forward1-$run"
  root "sed -i 's/AllowTcpForwarding local/AllowTcpForwarding no/' $guard/stage/forward1-$run$jump_conf"
  change "forward1-$run" 120 >/dev/null
  check 'confirm fails, naming the forward' confirm_fails "forward1-$run" 'forward to 127.0.0.1:22'
  check 'the old jump settings are live again' root "grep -q 'AllowTcpForwarding local' $jump_conf"
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'the forward works again' jump_works
}

case_root_lost() {
  echo "A change whose SSH settings would refuse root is reverted before SSH reads them"
  stage_ssh "root1-$run" 'PermitRootLogin no'
  check 'the change is refused, naming root' refused "root1-$run" 20 'would not let root log in'
  check 'root logs in' root true
  check 'the drop-in is gone' root "test ! -e $drop_in"
  check 'its outcome is reverted' outcome "root1-$run" reverted
  echo "A change that keeps the play user's login but loses root's by a key option is reverted by the timer"
  stage "root2-$run"
  root "mkdir -p $guard/stage/root2-$run/root/.ssh && sed 's/^/from=\"192.0.2.77\" /' /root/.ssh/authorized_keys >$guard/stage/root2-$run/root/.ssh/authorized_keys && chmod 600 $guard/stage/root2-$run/root/.ssh/authorized_keys"
  change "root2-$run" 20 >/dev/null
  check 'confirm fails, naming the root login' confirm_fails "root2-$run" 'login as root'
  sleep 25
  check 'root logs in again' root true
  check 'its outcome is reverted' outcome "root2-$run" reverted
}

# A change the guard refuses and reverts at once: it exits non-zero, saying why.
refused() {
  local said status=0
  said=$(root "puni-guard change $1 $2 ${paths[*]@Q}" 2>&1) || status=$?
  echo "    puni-guard said: $(tail -n 1 <<<"$said")"
  [ "$status" -ne 0 ] && grep -q "$3" <<<"$said"
}

# A change guard refuses before it changes anything: it exits non-zero, saying why, and leaves
# nothing armed.
refused_untouched() {
  local said status=0
  said=$(root "puni-guard change $1 60 ${paths[*]@Q}" 2>&1) || status=$?
  echo "    puni-guard said: $(tail -n 1 <<<"$said")"
  [ "$status" -ne 0 ] && grep -q "$2" <<<"$said" && root "test ! -e $guard/marker && test ! -e $guard/saved/$1"
}

case_unloaded() {
  echo 'A drop-in sshd has not read, which refuses the jump user, refuses every change, naming it'
  root "printf 'DenyUsers jump\n' >$stray"
  stage_harmless "unloaded1-$run"
  check 'the change is refused before anything changes' refused_untouched "unloaded1-$run" "changed after sshd last read them.*${stray}"
  check 'nothing changed' reverted_live
  check 'the forward works, as sshd never read the drop-in' jump_works
  echo 'Settings another hand had sshd reload, then put back as they were, refuse every change'
  root "rm $stray && systemctl reset-failed ssh.service ssh.socket && systemctl restart ssh.service"
  stage "hand0-$run"
  change "hand0-$run" 60 >/dev/null
  bun "$confirm" "$vm" "hand0-$run" >/dev/null
  # sshd now runs with MaxSessions 3, which no file says.
  root "printf 'MaxSessions 3\n' >$stray && systemctl reload ssh.service && rm $stray"
  stage_harmless "hand1-$run"
  check 'the change is refused, naming the drop-in directory' refused_untouched "hand1-$run" 'changed after sshd last read them.*sshd_config.d'
  check 'the preview check says so too' root "puni-guard ssh-loaded | grep -q '^not loaded: .*sshd_config.d'"
}

case_never_confirmed() {
  echo 'A node guard never had reload SSH, whose sshd started after its settings last changed, takes a change'
  root "rm -f $guard/ssh-loaded && systemctl reset-failed ssh.service ssh.socket && systemctl restart ssh.service"
  check 'its settings are loaded' root 'puni-guard ssh-loaded | grep -qx loaded'
  stage_harmless "never1-$run"
  local said
  said=$(change "never1-$run" 60)
  check "the change is made ($said)" test "$said" = "changed never1-$run"
  bun "$confirm" "$vm" "never1-$run" >/dev/null
  check 'and confirmed' outcome "never1-$run" kept
  echo 'The same node with no sshd running yet (its socket starts one) takes a change'
  root "rm -f $guard/ssh-loaded && printf 'MaxSessions 8\n' >$stray && systemctl stop ssh.service && systemctl is-active --quiet ssh.socket"
  check 'its settings are loaded' root 'puni-guard ssh-loaded | grep -qx loaded'
  stage_ssh "never2-$run" 'MaxAuthTries 4'
  said=$(change "never2-$run" 60)
  check "the change is made ($said)" test "$said" = "changed never2-$run"
  bun "$confirm" "$vm" "never2-$run" >/dev/null
  check 'and confirmed' outcome "never2-$run" kept
}

case_socket_mismatch() {
  echo 'ssh.socket listening elsewhere than SSH asks refuses every change, naming both'
  # sshd's settings ask for a port the socket lacks; nothing reloads, as an sshd started on a
  # socket it does not ask for does not serve it.
  root "printf 'Port 22\nPort 2222\n' >$stray"
  stage_harmless "socket1-$run"
  check 'the change is refused, naming what it listens on and what is asked' \
    refused_untouched "socket1-$run" 'ssh.socket listens on 0.0.0.0:22 \[::\]:22, but SSH.s settings ask for 0.0.0.0:22 0.0.0.0:2222 \[::\]:22 \[::\]:2222'
  check 'nothing changed' reverted_live
}

case_firewall_reverted() {
  echo "A firewall change reverted leaves SSH's settings files as sshd read them, so the next change is taken"
  stage "fwrevert1-$run"
  root "printf 'table inet puni-guard-test {\n}\n' >$guard/stage/fwrevert1-$run$table"
  check "the change carries SSH's files, staged before, unchanged" root "test -e $guard/stage/fwrevert1-$run$jump_conf"
  change "fwrevert1-$run" 10 >/dev/null
  sleep 18
  check 'its outcome is reverted' outcome "fwrevert1-$run" reverted
  check "SSH runs with its settings files" root 'puni-guard ssh-loaded | grep -qx loaded'
  stage_harmless "fwrevert2-$run"
  local said
  said=$(change "fwrevert2-$run" 60)
  check "the next change is made ($said)" test "$said" = "changed fwrevert2-$run"
  bun "$confirm" "$vm" "fwrevert2-$run" >/dev/null
}

case_staged_over_link() {
  echo 'Staged SSH settings are read as a change installs them: over a link, not through it'
  root "printf 'MaxSessions 7\n' >$early && ln -s ${early##*/} $later"
  stage "overlink1-$run"
  root "printf 'MaxSessions 4\n' >$guard/stage/overlink1-$run$later"
  check 'the earlier drop-in, which the change leaves alone, still says 7' \
    root "puni-guard sshd-settings overlink1-$run user=root,host=192.0.2.1,addr=192.0.2.1 | grep -qx 'maxsessions 7'"
  check 'the live earlier drop-in is untouched' root "grep -qx 'MaxSessions 7' $early"
}

case_jump_rejected() {
  echo 'A forward whose jump login the bastion refuses fails, though the controller holds the listed key'
  root "cat $jump_keys" >"$vms/guard-test-jump-keys"
  stage "rejected1-$run"
  root "sed -i 's/^/from=\"192.0.2.77\",/' $guard/stage/rejected1-$run$jump_keys"
  change "rejected1-$run" 120 >/dev/null
  check 'confirm fails, naming the forward' confirm_fails "rejected1-$run" 'forward to 127.0.0.1:22 did not reach'
  check 'the forward works again' jump_works
}

# A table like the agent's, whose file gives a set the addresses its output refuses.
refusing() {
  printf 'table inet puni-guard-test {\n  set refused4 {\n    type ipv4_addr; flags interval\n    elements = { %s }\n  }\n  chain output {\n    type filter hook output priority filter; policy accept;\n    ip daddr @refused4 reject\n  }\n}\n' "$1"
}

case_static_sets_kept() {
  echo "A revert puts back a set's members that a file gave it"
  stage "sets1-$run"
  refusing '198.51.100.0/24, 203.0.113.0/24' | root "cat >$guard/stage/sets1-$run$table"
  change "sets1-$run" 60 >/dev/null
  bun "$confirm" "$vm" "sets1-$run" >/dev/null
  stage "sets2-$run"
  refusing '203.0.113.0/24' | root "cat >$guard/stage/sets2-$run$table"
  change "sets2-$run" 10 >/dev/null
  sleep 18
  check 'its outcome is reverted' outcome "sets2-$run" reverted
  check 'the set has both its members again' \
    root "nft list set inet puni-guard-test refused4 | grep -q 198.51.100.0/24 && nft list set inet puni-guard-test refused4 | grep -q 203.0.113.0/24"
}

case_settings_link() {
  echo "Reading staged SSH settings never changes a live file through a link"
  root "mv /etc/ssh/sshd_config.d $linked_dir && ln -s $linked_dir /etc/ssh/sshd_config.d"
  stage "settings1-$run"
  root ": >$guard/stage/settings1-$run/etc/ssh/sshd_config.d/10-puni.conf.puni-guard-absent"
  local status=0
  root "puni-guard sshd-settings settings1-$run user=root,host=192.0.2.1,addr=192.0.2.1" >/dev/null 2>&1 || status=$?
  check 'the settings are not read through the link' test "$status" -ne 0
  check 'the live drop-in is still there' root "test -e $linked_dir/10-puni.conf"
}

case_unowned_table() {
  echo "A revert leaves alone a table the change does not own, made while it waited"
  stage_harmless "unowned1-$run"
  change "unowned1-$run" 10 >/dev/null
  # inet filter, as a plat's or an agent's change owns it no more than this one: the bastion's
  # file deletes it, so it is made once the change is loaded.
  root 'nft add table inet filter && nft add chain inet filter guard-test-during'
  sleep 18
  check 'the change is undone' reverted_live
  check 'the table made meanwhile stays' root 'nft list chain inet filter guard-test-during >/dev/null'
}

case_snapshot_partial() {
  echo 'A change whose firewall snapshot is written short is refused, and nothing is changed or armed'
  root 'nft add table inet puni-runtime-test && nft add chain inet puni-runtime-test guard-test'
  stage_harmless "partial1-$run"
  root "mkdir -p /run/guard-test-bin && printf '#!/bin/sh\ncase \"\$*\" in *filled*|*\"elements = \"*) head -c 10; exit 1 ;; esac\nexec /usr/bin/awk \"\$@\"\n' >/run/guard-test-bin/awk && chmod +x /run/guard-test-bin/awk"
  local status=0
  root "PATH=/run/guard-test-bin:\$PATH puni-guard change partial1-$run 60 ${paths[*]@Q}" >/dev/null 2>&1 || status=$?
  root 'rm -rf /run/guard-test-bin'
  check 'the change is refused' test "$status" -ne 0
  check 'nothing changed' reverted_live
  check 'no marker is left' no_marker
  check 'the boot unit and timer are off' disarmed
}

case_operator_lost() {
  echo "A change that keeps root's login but loses the play user's is reverted at once"
  stage_ssh "operator1-$run" 'DenyUsers ops'
  change "operator1-$run" 120 >/dev/null
  check 'confirm fails, naming the login' confirm_fails "operator1-$run" 'login as ops by their key failed'
  check 'the drop-in is gone' root "test ! -e $drop_in"
  check 'ops logs in again' ssh "${fresh[@]}" -l ops "$vm" true
  check 'its outcome is reverted' outcome "operator1-$run" reverted
}

case_forward_refused() {
  echo 'A firewall change that leaves the jump user unable to reach a target that was up is reverted at once'
  stage "refused1-$run"
  root "printf 'table inet puni-guard-test {\n  chain output {\n    type filter hook output priority filter; policy accept;\n    meta skuid \"jump\" tcp dport 22 reject with tcp reset\n  }\n}\n' >$guard/stage/refused1-$run$table"
  change "refused1-$run" 120 >/dev/null
  check 'the forward fails while the change is live' root "nft list table inet puni-guard-test >/dev/null"
  check 'confirm fails: a forward refused is not one that works' confirm_fails "refused1-$run" 'forward to 127.0.0.1:22 did not reach'
  check 'the table is gone' root '! nft list table inet puni-guard-test >/dev/null 2>&1'
  check 'the forward works again' jump_works
}

case_loaded_firewall() {
  echo "A revert puts back the firewall as it was loaded, not as its files say, and keeps others' tables"
  root 'nft add table inet puni-runtime-test && nft add table inet k3s-guard-test'
  stage_harmless "loaded1-$run"
  change "loaded1-$run" 10 >/dev/null
  check 'the change loads the files: the table only loaded before is gone' root '! nft list table inet puni-runtime-test >/dev/null 2>&1'
  check "another program's table stays" root 'nft list table inet k3s-guard-test >/dev/null'
  sleep 18
  check 'the change is undone' reverted_live
  check 'the table loaded before the change is loaded again' root 'nft list table inet puni-runtime-test >/dev/null'
  check "another program's table still stays" root 'nft list table inet k3s-guard-test >/dev/null'
}

case_service_state() {
  echo 'A firewall that is not running changes only under a revert, even when no file differs'
  root 'systemctl disable --quiet nftables.service && systemctl stop nftables.service'
  stage "service1-$run"
  local said
  said=$(change "service1-$run" 10)
  check "the change is made under a revert ($said)" test "$said" = "changed service1-$run"
  check 'the firewall runs' root 'systemctl is-active --quiet nftables.service'
  sleep 18
  check 'the revert stops it again' root '! systemctl is-active --quiet nftables.service'
  check 'and disables it again' root '! systemctl is-enabled --quiet nftables.service'
  check "puni's table is still loaded, as before the change" root 'nft list table inet puni >/dev/null'
  check 'its outcome is reverted' outcome "service1-$run" reverted
}

case_key_only() {
  echo "A change of the jump user's keys alone, which breaks the forward, is reverted at once"
  root "cat $jump_keys" >"$vms/guard-test-jump-keys"
  stage "keys1-$run"
  root "sed -i 's/AAAA[^ ]*/AAAAC3NzaC1lZDI1NTE5AAAAIBXCv0Tg7CBRNs8mnkp6y5L6KbTznO6wNb0ldp+QcRA9/' $guard/stage/keys1-$run$jump_keys"
  change "keys1-$run" 120 >/dev/null
  check 'the new key file, without the jump key, is live' root "! grep -qF '$(cut -d' ' -f2 "$vms/jump_ed25519.pub")' $jump_keys"
  check 'confirm fails, naming the forward' confirm_fails "keys1-$run" 'forward to 127.0.0.1:22'
  check 'the old key works again' jump_works
  rm -f "$vms/guard-test-jump-keys"
}

# Moves SSH to another port, then runs what follows in the same session, which the move ends.
listener_change() {
  stage_ssh "$1" 'Port 2222'
  root "puni-guard change $1 $2 ${paths[*]@Q} >/dev/null${3:+ && $3}" || true
}

case_listener() {
  echo 'A change that moves SSH to another port is reverted by the timer, and SSH listens where it did'
  local mode
  mode=$(root 'systemctl is-enabled ssh.socket 2>/dev/null; systemctl is-active ssh.socket 2>/dev/null' | paste -sd,)
  listener_change "listener1-$run" 20
  check 'confirm fails: nothing answers where SSH was' confirm_fails "listener1-$run" 'login as root'
  sleep 30
  check 'SSH answers on its old port again' wait_for_ssh
  check 'and not on the other' root '! ss -Htln "sport = :2222" | grep -q .'
  check "SSH is started as it was ($mode)" \
    test "$(root 'systemctl is-enabled ssh.socket 2>/dev/null; systemctl is-active ssh.socket 2>/dev/null' | paste -sd,)" = "$mode"
}

case_listener_reboot() {
  echo 'A change that moves SSH to another port, then a reboot: SSH listens where it did'
  listener_change "listener2-$run" 600 'systemctl reboot'
  sleep 15
  check 'SSH answers on its old port after the reboot' wait_for_ssh
  check 'and not on the other' root '! ss -Htln "sport = :2222" | grep -q .'
  check 'its outcome is reverted' outcome "listener2-$run" reverted
}

case_revert_retried() {
  echo 'A revert that cannot finish loads the old firewall, keeps the marker, and is tried again'
  stage_harmless "retry1-$run"
  change "retry1-$run" 10 >/dev/null
  root "chattr +i $drop_in"
  sleep 18
  check 'the firewall is reverted though a file could not be' root '! nft list table inet puni-guard-test >/dev/null 2>&1'
  check 'the marker stays' root "test -e $guard/marker"
  check 'the log says the revert is incomplete' root "grep -q 'revert of retry1-$run incomplete' $guard/log"
  root "chattr -i $drop_in"
  sleep 15
  check 'the next try finishes' reverted_live
  check 'the marker is gone' no_marker
  check 'its outcome is reverted' outcome "retry1-$run" reverted
}

case_foreign_marker() {
  echo "No other play's change is taken, not even as unchanged, while a change waits"
  stage_harmless "first1-$run"
  change "first1-$run" 60 >/dev/null
  stage "second1-$run"
  local status=0
  change "second1-$run" 60 >/dev/null 2>&1 || status=$?
  check 'a play that would change nothing is refused' test "$status" -ne 0
  bun "$confirm" "$vm" "first1-$run" >/dev/null
  check 'the waiting change is confirmed' outcome "first1-$run" kept
}

case_symlink() {
  echo 'A change to a path that is a link replaces the link; a revert puts the link back, its target untouched'
  root "printf 'MaxSessions 10\n' >$link_target && ln -s $link_target $link && systemctl reset-failed ssh.service ssh.socket && systemctl restart ssh.service"
  stage "link1-$run"
  root "printf 'MaxSessions 9\n' >$guard/stage/link1-$run$link"
  change "link1-$run" 10 >/dev/null
  check "the link's target is untouched by the change" root "grep -qx 'MaxSessions 10' $link_target"
  sleep 18
  check 'the link is back' root "test -L $link"
  check "the link's target is untouched" root "grep -qx 'MaxSessions 10' $link_target"
}

case_revert_interrupted() {
  echo 'A revert cut off after the marker went: confirm says reverted, not unchanged'
  stage_harmless "cut1-$run"
  change "cut1-$run" 120 >/dev/null
  root "PUNI_GUARD_PAUSE_AT=unmarked PUNI_GUARD_PAUSE_SECONDS=30 puni-guard revert cut1-$run" >/dev/null 2>&1 &
  local client=$!
  until_paused "[p]uni-guard(\.bash)? revert cut1-$run" 30 || echo '  (the operation never reached its pause)'
  root "pkill -KILL -f '[p]uni-guard(\.bash)? revert cut1-$run'" || true
  wait "$client" 2>/dev/null || true
  check 'the marker is gone' no_marker
  check 'confirm fails: the change was reverted' confirm_fails "cut1-$run" 'was reverted'
}

case_forward_host_key() {
  echo 'A forward that reaches an SSH server with another host key, or one with no host key known, fails'
  echo "127.0.0.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBXCv0Tg7CBRNs8mnkp6y5L6KbTznO6wNb0ldp+QcRA9" >"$known"
  stage_harmless "hostkey1-$run"
  change "hostkey1-$run" 120 >/dev/null
  check 'confirm fails, naming the forward' confirm_fails "hostkey1-$run" 'forward to 127.0.0.1:22 did not reach'
  check 'the change is undone' reverted_live
  : >"$known"
  stage_harmless "hostkey2-$run"
  change "hostkey2-$run" 120 >/dev/null
  check 'confirm fails: no host key is known, so the forward cannot be checked' confirm_fails "hostkey2-$run" 'no host key is known for 127.0.0.1:22'
  check 'the change is undone' reverted_live
  write_known
}

case_no_key() {
  echo "A login whose key the controller does not hold fails, rather than passing by another key"
  stage_harmless "nokey1-$run"
  change "nokey1-$run" 120 >/dev/null
  local status=0 said
  said=$(PUNI_KEYS=/nonexistent bun "$confirm" "$vm" "nokey1-$run") || status=$?
  echo "    confirm said: $said"
  check 'confirm fails, naming the key not held' test "$status" -ne 0 -a -n "$(grep 'no key of ops' <<<"$said")"
  check 'the change is undone' reverted_live
}

case_unfinished() {
  echo 'An operation killed after it installed the files, before it was whole: confirm reverts it, it does not keep it'
  stage_harmless "unfinished1-$run"
  root "PUNI_GUARD_PAUSE_AT=installed PUNI_GUARD_PAUSE_SECONDS=60 puni-guard change unfinished1-$run 600 ${paths[*]@Q}" >/dev/null 2>&1 &
  local client=$!
  until_paused "[p]uni-guard(\.bash)? change unfinished1-$run" 60 || echo '  (the operation never reached its pause)'
  root "pkill -KILL -f '[p]uni-guard(\.bash)? change unfinished1-$run'" || true
  wait "$client" 2>/dev/null || true
  check 'the change is left applying' root "grep -qx 'applying unfinished1-$run' $guard/phase"
  check 'confirm fails: the change was not whole' confirm_fails "unfinished1-$run" 'was not whole'
  check 'the change is undone' reverted_live
  check 'the marker is gone' no_marker
  check 'the boot unit and timer are off' disarmed
  check 'its outcome is reverted' outcome "unfinished1-$run" reverted
}

case_play_failed() {
  echo 'After a play that failed, confirm --revert has the node revert its change, and says so only once it did'
  stage_harmless "failed1-$run"
  change "failed1-$run" 600 >/dev/null
  local said
  said=$(bun "$confirm" --revert "$vm" "failed1-$run")
  check "confirm --revert says reverted ($said)" grep -q "^reverted failed1-$run" <<<"$said"
  check 'the change is undone' reverted_live
  check 'the boot unit and timer are off' disarmed
  stage_harmless "failed2-$run"
  change "failed2-$run" 600 >/dev/null
  root "chattr +i $drop_in"
  local status=0
  said=$(bun "$confirm" --revert "$vm" "failed2-$run") || status=$?
  root "chattr -i $drop_in"
  check "a revert that could not finish is not reported as done ($said)" test "$status" -ne 0
  check 'the marker stays for the timer' root "test -e $guard/marker"
  root "puni-guard revert failed2-$run" >/dev/null
}

case_snapshot_failed() {
  echo 'A change whose firewall snapshot fails is refused, and nothing is changed or armed'
  stage_harmless "snapshot1-$run"
  root "mkdir -p /run/guard-test-bin && printf '#!/bin/sh\ncase \"\$*\" in *\"list table\"*) exit 1 ;; esac\nexec /usr/sbin/nft \"\$@\"\n' >/run/guard-test-bin/nft && chmod +x /run/guard-test-bin/nft"
  local status=0
  root "PATH=/run/guard-test-bin:\$PATH puni-guard change snapshot1-$run 60 ${paths[*]@Q}" >/dev/null 2>&1 || status=$?
  root 'rm -rf /run/guard-test-bin'
  check 'the change is refused' test "$status" -ne 0
  check 'nothing changed' reverted_live
  check 'no marker is left' no_marker
  check 'the boot unit and timer are off' disarmed
}

case_ssh_untouched() {
  echo 'A change of the firewall alone neither reloads nor restarts SSH'
  local before since
  before=$(root 'systemctl show -p InvocationID --value ssh.service')
  # The next whole second: --since takes whole seconds, and clean's reload may share this one.
  since=$(root 'sleep 1; date +%s')
  stage "fwonly1-$run"
  root "printf 'table inet puni-guard-test {\n}\n' >$guard/stage/fwonly1-$run$table"
  change "fwonly1-$run" 60 >/dev/null
  bun "$confirm" "$vm" "fwonly1-$run" >/dev/null
  check 'SSH runs as the same invocation' test "$(root 'systemctl show -p InvocationID --value ssh.service')" = "$before"
  check 'SSH was not reloaded' root "! journalctl -q -u ssh.service --since @$since | grep -qi reload"
}

all=(killed_before_login reboot_before_login confirm_changes_nothing killed_after_arming
  timer_before_marker timer_before_change forward_lost root_lost operator_lost forward_refused
  loaded_firewall service_state key_only listener listener_reboot revert_retried foreign_marker
  symlink revert_interrupted forward_host_key no_key unfinished play_failed snapshot_failed
  ssh_untouched unloaded never_confirmed socket_mismatch firewall_reverted staged_over_link jump_rejected static_sets_kept
  settings_link unowned_table snapshot_partial)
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
