#!/usr/bin/env bash
# The proxy server's cases on a disposable agentproxy test VM, converged with the agentproxy
# playbook and vars that name SENDER among gateway_collectors_senders. Never point this at a real
# server: it sets the modes.
#
# Usage: cases.sh VM CHANGE_ID
#   CHANGE_ID: the id of the apply that first converged the VM, whose saved state shows the
#   services it held.
set -euo pipefail
usage='usage: cases.sh VM CHANGE_ID'
vm=${1:?$usage}
id=${2:?$usage}
[[ $vm =~ ^t[0-9]+agentproxy[0-9]+$ ]] || {
  echo "cases.sh runs on a test agentproxy VM only, named like t1agentproxy1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
root() { ssh -F "$vms/ssh_config" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -l root "$vm" "$@"; }
failures=0
check() {
  local what=$1
  shift
  if "$@"; then echo "  ok: $what"; else
    echo "  FAILED: $what"
    failures=$((failures + 1))
  fi
}
refused() { ! "$@"; }
gateway=$(root "sed -n 's/^model_gateway=//p' /etc/puni/agent-proxy/config")
port=4000

echo "agentgateway's loopback port is Caddy's and root's alone"
check 'root reaches it' root "curl -s -o /dev/null -m 5 http://127.0.0.1:$port/"
check 'Caddy reaches it' root "runuser -u caddy -- curl -s -o /dev/null -m 5 http://127.0.0.1:$port/"
check 'another user is refused' refused root "runuser -u nobody -- curl -s -o /dev/null -m 5 http://127.0.0.1:$port/"
check 'Clawpatrol is refused' refused root "runuser -u clawpatrol -- curl -s -o /dev/null -m 5 http://127.0.0.1:$port/"

echo 'SSH and the collectors admit only their sources'
rules=$(root 'nft list table inet puni')
check 'SSH has a source limit' grep -Eq 'saddr .* tcp dport 22 ' <<<"$rules"
check 'port 4328 has a source limit' grep -Eq 'saddr .* tcp dport 4328 ' <<<"$rules"
check 'port 4338 has a source limit' grep -Eq 'saddr .* tcp dport 4338 ' <<<"$rules"
# An accept for a collector port that names no source would admit everyone.
open_to_all() { awk '/tcp dport/ && /4328|4338/ && /accept/ && !/saddr/' <<<"$rules" | grep -q .; }
check 'neither collector port is accepted from everyone' refused open_to_all

echo 'the first apply held each service it started behind its firewall'
units=$(root "cat /var/lib/puni/guard/saved/$id/units")
for unit in otelcol-contrib otelcol-first otelcol-platform agentgateway caddy chrony clawpatrol; do
  check "$unit is held" grep -Eq "^$unit\\.service .* held$" <<<"$units"
done

echo "every mode renders a policy Clawpatrol's validator takes, and its fixtures pass"
for mode in open ask read-only off; do
  servers=$(root "awk '!/^#/ { print \$1 }' /etc/puni/agent-proxy/servers")
  args=$(for server in $servers; do printf '%s %s ' "$server" "$mode"; done)
  check "all $mode" root "puni-agent-proxy set $args >/dev/null"
done
check 'the live policy lists the literal address first, then the name agents dial' \
  root "grep -Eq 'hosts = \\[\"[0-9.]+:22\", \"[a-z0-9.-]+:22\"\\]' /etc/clawpatrol/policy.hcl"
check "the model gateway's name is in the live policy" root "grep -q '$gateway' /etc/clawpatrol/policy.hcl"
check 'Clawpatrol stays off without an approved build' refused root 'systemctl is-active --quiet clawpatrol'

echo 'a revert finishes when a held service was never written, as when the play failed first'
held=cases-held-$(date +%s)
root "puni-guard stage $held >/dev/null && printf 'table inet puni-guard-test {\n}\n' >/var/lib/puni/guard/stage/$held/etc/puni/nftables.d/90-guard-test.nft"
root "puni-guard change $held 300 --path='login ops' --hold=puni-never-written.service" >/dev/null
check 'the revert ends reverted' root "puni-guard revert $held 2>/dev/null | tail -1 | grep -qx 'reverted $held'"
check 'its table is gone' refused root 'nft list table inet puni-guard-test >/dev/null 2>&1'

echo "$failures failed"
[ "$failures" -eq 0 ]
