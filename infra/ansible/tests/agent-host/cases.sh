#!/usr/bin/env bash
# The tunnel's lockout case on a disposable agent test VM. It waits out a revert timer that takes
# the tunnel down, so never point this at a real server.
#
# Usage: cases.sh VM CHANGE_ID
#
# Before it: converge the VM with the agent playbook with agent_host_tunnel_up false and confirm
# that, so the tunnel is down; then apply it again with agent_host_tunnel_up true, a short
# guard_timeout and the change id CHANGE_ID, and do not confirm: the controller is killed after
# the play. The tunnel is then up, as a full tunnel to a proxy that does not answer, with the
# firewall's marking keeping SSH's replies out of it. This waits out the timer and checks that the
# host answers SSH, with the tunnel, its marking and its routing rules gone together.
set -euo pipefail
vm=${1:?usage: cases.sh VM CHANGE_ID}
id=${2:?usage: cases.sh VM CHANGE_ID}
[[ $vm =~ ^t[0-9]+agent[0-9]+$ ]] || {
  echo "cases.sh runs on a test agent VM only, named like t1agent1; $vm is not" >&2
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

echo 'A first tunnel-up apply whose controller was killed: the host answers SSH after the timer'
check "the change $id waits, with the tunnel up" \
  root "test \"\$(head -n 1 /var/lib/puni/guard/marker)\" = $id && systemctl is-active --quiet wg-quick@wg0.service"
# Until the marker goes, or SSH stops answering.
while root "test -e /var/lib/puni/guard/marker" 2>/dev/null; do sleep 5; done
check 'the host answers SSH after the timer' wait_for_ssh
check 'the tunnel is down' root '! systemctl is-active --quiet wg-quick@wg0.service && ! ip link show wg0 >/dev/null 2>&1'
check 'the tunnel no longer starts at boot' root '! systemctl is-enabled --quiet wg-quick@wg0.service'
check "its routing rule is gone" root '! ip rule show | grep -q "^100:"'
check "the marking that kept SSH out of the tunnel is gone with it, as it was before" \
  root '! nft list table inet puni-agent-tunnel 2>/dev/null | grep -q "chain leaving"'
check 'its outcome is reverted' root "grep -qx reverted /var/lib/puni/guard/outcomes/$id"
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo 'every case passed'
