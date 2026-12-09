#!/bin/bash
# What the jump key may do, tried from this machine against a disposable bast test VM converged
# with the bast playbook, bastion_forward_to [LISTED] and the jump key whose private half is
# jump_ed25519 in the test VMs' directory: no command, no terminal, and a forward to LISTED alone.
#
# Usage: jump.sh VM LISTED   (LISTED as host:port, the one entry of bastion_forward_to)
#
# Prints PASS or FAIL per case and exits 1 on any FAIL.
set -uo pipefail
usage='usage: jump.sh VM LISTED'
vm=${1:?$usage} listed=${2:?$usage}
[[ $vm =~ ^t[0-9]+bast[0-9]+$ ]] || {
  echo "jump.sh runs on a test bastion VM only, named like t1bast1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
fails=0
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; fails=$((fails + 1)); }
j=(ssh -F "$vms/ssh_config" -i "$vms/jump_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes
  -o ConnectTimeout=10 -l jump)
out=$(timeout 20 "${j[@]}" "$vm" 'id; echo SHELL-OK' 2>&1)
[[ $out == *SHELL-OK* ]] && fail "the jump user runs a command: $out" || pass 'the jump user runs no command'
out=$(timeout 20 "${j[@]}" -tt "$vm" 2>&1 </dev/null)
[[ $out == *'$ '* || $out == *'# '* || $out == *uid=* ]] && fail "the jump user gets a terminal shell: $out" || pass 'the jump user gets no terminal shell'
# A forward the server refuses prints "administratively prohibited"; an admitted one reaches the
# target, or fails to connect to it, without that message.
forward() { timeout 15 "${j[@]}" -W "$1" "$vm" </dev/null 2>&1 | head -c 300; }
out=$(forward "$listed")
[[ $out == *'administratively prohibited'* ]] && fail "the listed $listed is refused: $out" || pass "the listed $listed is admitted"
host=${listed%:*}
for target in "$host:80" "$host:2222" 127.0.0.1:22 localhost:22 192.0.2.9:22; do
  [ "$target" = "$listed" ] && continue
  out=$(forward "$target")
  [[ $out == *'administratively prohibited'* ]] && pass "a forward to $target is refused" || fail "a forward to $target is not refused: ${out//$'\n'/ | }"
done
# A local forward to a socket on the bastion.
sock=$(mktemp -u)
log=$(mktemp)
timeout 15 "${j[@]}" -N -L "$sock:/run/systemd/journal/stdout" "$vm" 2>"$log" &
pid=$!
for _ in $(seq 20); do [ -S "$sock" ] && break; sleep 0.5; done
python3 -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.connect(sys.argv[1]); s.settimeout(3); s.recv(10)' "$sock" 2>/dev/null
sleep 1
kill $pid 2>/dev/null
wait $pid 2>/dev/null
rm -f "$sock"
grep -q 'open failed' "$log" && pass 'a forward to a socket on the bastion is refused' || fail "a forward to a socket on the bastion is not refused: $(tr '\n' ' ' <"$log")"
rm -f "$log"
echo "fails=$fails"
[ $fails = 0 ]
