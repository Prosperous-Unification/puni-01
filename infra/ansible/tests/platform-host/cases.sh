#!/usr/bin/env bash
# What the platform server's firewall admits, tried from each network of a disposable plat test VM.
# Never point this at a real server: the last case cuts SSH off until the guard reverts it.
#
# Usage: cases.sh VM [CASE...]   (all cases when none is named)
#
# The VM must come from `puni dash ops vm up` (a plat name), have had network.sh run on it as root,
# and have been converged with the plat playbook and the vars network.sh names (private ens3 at
# its address, the controller's source address as the bastion, public pub0), with root logging in by
# the VMs' key.
set -euo pipefail
vm=${1:?usage: cases.sh VM [CASE...]}
shift
[[ $vm =~ ^t[0-9]+plat[0-9]+$ ]] || {
  echo "cases.sh runs on a test plat VM only, named like t1plat1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
here=$(cd "$(dirname "$0")" && pwd)
confirm=${PUNI_CONFIRM:-$here/../../controller/confirm}
fresh=(-F "$vms/ssh_config" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=10)
export PUNI_SSH_ARGS="-F $vms/ssh_config"
run=$(date +%s)
next=/var/lib/puni/guard/next
table=/etc/puni/nftables.d/platform-host.nft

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
# connects NAMESPACE ADDRESS PORT: whether a TCP connection from that namespace is answered.
connects() {
  root "ip netns exec $1 python3 -c 'import socket, sys; socket.create_connection((sys.argv[1], int(sys.argv[2])), 4)' $2 $3" 2>/dev/null
}
refused() { ! connects "$@"; }
private4() { root "ip -4 -o addr show dev ens3 | awk '{ sub(\"/.*\", \"\", \$4); print \$4; exit }'"; }
site6() { root "ip -6 -o addr show dev ens3 scope site | awk '{ sub(\"/.*\", \"\", \$4); print \$4; exit }'"; }

# A listener on every address of the VM, for ports that are not SSH.
listen() {
  root 'systemd-run --quiet --collect --unit=puni-test-listener python3 -m http.server 8081 --bind :: --directory /usr/share/doc' 2>/dev/null || true
  root 'systemd-run --quiet --collect --unit=puni-test-outside ip netns exec outside python3 -m http.server 8000 --bind 192.0.2.2 --directory /usr/share/doc' 2>/dev/null || true
  sleep 1
}

case_bastion_ssh() {
  echo 'SSH from the bastion to the private address is admitted'
  check 'a fresh login from the bastion works' root true
}

case_other_private_ssh() {
  echo 'SSH from another private address is dropped'
  check 'another private address reaches a port that is not SSH (the way works)' connects lan "$(private4)" 8081
  check 'it does not reach SSH' refused lan "$(private4)" 22
}

case_public_ssh() {
  echo 'Nothing new comes in on the public interface, SSH included'
  check 'SSH on the public interface is dropped' refused outside 192.0.2.1 22
  check 'another port on the public interface is dropped' refused outside 192.0.2.1 8081
}

case_tailnet_ssh() {
  echo 'SSH on the tailnet interface is dropped'
  check 'the tailnet reaches a port that is not SSH (the way works)' connects tail 198.51.100.1 8081
  check 'it does not reach SSH' refused tail 198.51.100.1 22
}

case_private_ipv6() {
  echo 'A new IPv6 connection on the private interface is dropped'
  check 'IPv6 on the private interface does not reach a listening port' refused lan "$(site6)" 8081
}

case_replies() {
  echo "Replies to the host's own connections come in on the public interface"
  check 'the host fetches from a server on the public side' \
    root 'curl --silent --fail --max-time 5 --output /dev/null http://192.0.2.2:8000/'
}

case_lockout_reverted() {
  echo 'A firewall change that cuts the bastion off is reverted by the timer'
  local bastion
  bastion=$(root 'echo "${SSH_CONNECTION%% *}"')
  root "cp -p $next$table /root/platform-host.nft.good && sed -i 's/ip saddr $bastion /ip saddr 192.0.2.99 /g' $next$table"
  root "puni-guard change lockout-$run 20" >/dev/null
  local status=0
  "$confirm" "$vm" root "lockout-$run" >/dev/null 2>&1 || status=$?
  check 'confirm fails: no fresh login gets through' test "$status" -ne 0
  sleep 30
  check 'a fresh login works again' root true
  check 'the bastion rule is back' root "nft list table inet puni-platform-host | grep -q 'ip saddr $bastion '"
  check 'the log says the timer reverted it' root "grep -q ' reverted lockout-$run\$' /var/lib/puni/guard/log"
  root "cp -p /root/platform-host.nft.good $next$table"
}

all=(bastion_ssh other_private_ssh public_ssh tailnet_ssh private_ipv6 replies lockout_reverted)
[ $# -gt 0 ] || set -- "${all[@]}"
listen
for name in "$@"; do "case_$name"; done
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo 'every case passed'
