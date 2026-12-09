#!/usr/bin/env bash
# The agent host's lockout cases on a disposable agent test VM. Each waits out a revert timer, so
# never point this at a real server.
#
# Usage: scenarios.sh VM tunnel CHANGE_ID
#        scenarios.sh VM removal CHANGE_ID OPERATOR
#
# tunnel: before it, converge a blank VM (no WireGuard settings yet) with the agent playbook, with
# agent_host_tunnel_up true from the first apply, a short guard_timeout and the change id
# CHANGE_ID, and kill the controller after the play, so the change is not confirmed. The tunnel is
# then up, as a full tunnel to a proxy that does not answer, with the firewall's marking keeping
# SSH's replies out of it. This waits out the timer and checks that the host answers SSH, with the
# tunnel, its settings, its marking and its routing rules gone together.
#
# removal: before it, converge the VM with OPERATOR listed and confirm that; then apply it again
# without OPERATOR, a short guard_timeout and the change id CHANGE_ID, and kill the controller.
# OPERATOR's sudo and keys are then gone; this waits out the timer and checks they are back.
set -euo pipefail
usage='usage: scenarios.sh VM tunnel CHANGE_ID, or scenarios.sh VM removal CHANGE_ID OPERATOR'
vm=${1:?$usage}
case_name=${2:?$usage}
id=${3:?$usage}
[[ $vm =~ ^t[0-9]+agent[0-9]+$ ]] || {
  echo "scenarios.sh runs on a test agent VM only, named like t1agent1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
fresh=(-F "$vms/ssh_config" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=10)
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
wait_for_ssh() {
  local tries=0
  until root true 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 24 ] || return 1
    sleep 5
  done
}

wait_for_revert() {
  # Until the marker goes, or SSH stops answering.
  while root "test -e /var/lib/puni/guard/marker" 2>/dev/null; do sleep 5; done
  check 'the host answers SSH after the timer' wait_for_ssh
  check 'its outcome is reverted' root "grep -qx reverted /var/lib/puni/guard/outcomes/$id"
}

case $case_name in
  tunnel)
    echo 'A first tunnel-up apply whose controller was killed: the host answers SSH after the timer'
    check "the change $id waits, with the tunnel up" \
      root "test \"\$(head -n 1 /var/lib/puni/guard/marker)\" = $id && systemctl is-active --quiet wg-quick@wg0.service"
    check 'there were no WireGuard settings before it' \
      root "grep -qx /etc/wireguard/wg0.conf /var/lib/puni/guard/saved/$id/absent"
    wait_for_revert
    check 'the tunnel is down' root '! systemctl is-active --quiet wg-quick@wg0.service && ! ip link show wg0 >/dev/null 2>&1'
    check 'the tunnel no longer starts at boot' root '! systemctl is-enabled --quiet wg-quick@wg0.service'
    check 'its settings are gone, as before' root '! test -e /etc/wireguard/wg0.conf'
    check "wg-quick's routing rules are gone, IPv4 and IPv6" \
      root '! ip rule show | grep -qE "lookup 51820|suppress_prefixlength" && ! ip -6 rule show | grep -qE "lookup 51820|suppress_prefixlength"'
    check 'no route is left in its table' root '! ip route show table all | grep -q "dev wg0"'
    check 'the marking that kept SSH out of the tunnel is gone with it, as it was before' \
      root '! nft list table inet puni-agent-tunnel 2>/dev/null | grep -q "chain leaving"'
    ;;
  removal)
    operator=${4:?$usage}
    echo "An apply that took $operator off the list, whose controller was killed: their access is back after the timer"
    home=$(root "getent passwd $operator | cut -d: -f6")
    check "the change $id waits, with $operator's sudo and keys gone" \
      root "test \"\$(head -n 1 /var/lib/puni/guard/marker)\" = $id && ! test -e /etc/sudoers.d/puni-$operator && ! test -e $home/.ssh/authorized_keys"
    wait_for_revert
    check "$operator's sudo is back" root "test -s /etc/sudoers.d/puni-$operator"
    check "$operator's keys are back" root "test -s $home/.ssh/authorized_keys"
    ;;
  *)
    echo "$usage" >&2
    exit 2
    ;;
esac
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo 'every case passed'
