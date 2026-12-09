#!/usr/bin/env bash
# The proxy server's cases on a disposable agentproxy test VM, converged with the agentproxy
# playbook and vars that name SENDER among gateway_collectors_senders. Never point this at a real
# server: it sets the modes.
#
# Usage: scenarios.sh VM CHANGE_ID
#   CHANGE_ID: the id of the apply that first converged the VM, whose saved state shows the
#   services it held.
set -euo pipefail
usage='usage: scenarios.sh VM CHANGE_ID'
vm=${1:?$usage}
id=${2:?$usage}
[[ $vm =~ ^t[0-9]+agentproxy[0-9]+$ ]] || {
  echo "scenarios.sh runs on a test agentproxy VM only, named like t1agentproxy1; $vm is not" >&2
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

echo "agentgateway's admin, stats and readiness ports are root's alone"
check 'root reaches the admin port' root 'curl -s -o /dev/null -m 5 http://127.0.0.1:15000/'
for admin in 15000 15020 15021; do
  check "another user is refused on $admin" refused root "runuser -u nobody -- curl -s -o /dev/null -m 5 http://127.0.0.1:$admin/"
done

echo 'Caddy serves no HTTP/3, so no UDP port 443 skips the TCP limit'
check 'nothing listens on UDP port 443' refused root "ss -Hulnp 'sport = :443' | grep -q ."
# A listener of root's own on UDP 443 tells what reaches it from whom; Caddy has the port free.
udp_reaches() {
  root bash -s "$1" <<'SCRIPT'
user=$1
address=$(ip -4 -o route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
rm -f /run/udp443
timeout 4 python3 -c "import socket,sys; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind(('$address',443)); open('/run/udp443','w').write(s.recv(64).decode())" &
sleep 1
runuser -u "$user" -- python3 -c "import socket; socket.socket(socket.AF_INET,socket.SOCK_DGRAM).sendto(b'$user',('$address',443))" 2>/dev/null || true
wait
grep -qx "$user" /run/udp443 2>/dev/null
SCRIPT
}
check "root's UDP reaches port 443 on the private address" udp_reaches root
check "another user's UDP is refused there, whatever Caddy serves" refused udp_reaches nobody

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
for unit in otelcol-contrib otelcol-first otelcol-platform agentgateway caddy clawpatrol; do
  check "$unit is held" grep -Eq "^$unit\\.service .* held$" <<<"$units"
done
check 'the time service was set by the change, which saved it running' grep -qx 'chrony.service active enabled' <<<"$units"

echo "the time service's allow changes under guard, and a revert runs it from the old one"
check 'its allow is a path guard stages' root 'grep -qx /etc/chrony/conf.d/puni-agent-host.conf /var/lib/puni/guard/staged-paths'
agent=$(root "sed -n 's/^allow //p' /etc/chrony/conf.d/puni-agent-host.conf")
# chronyc exits 0 whether or not it allows; its reply says which.
allowed() { root "chronyc accheck $1" | grep -q "^208 "; }
check 'it answers the agent host' allowed "$agent"
check 'it answers no one else' refused allowed 192.0.2.7
timed=cases-chrony-$(date +%s)
root "puni-guard stage $timed >/dev/null && mkdir -p /var/lib/puni/guard/stage/$timed/etc/chrony/conf.d && printf 'allow 192.0.2.7\n' >/var/lib/puni/guard/stage/$timed/etc/chrony/conf.d/puni-agent-host.conf"
root "puni-guard change $timed 300 --path='login ops' --unit='chrony.service started enabled /etc/chrony/conf.d/puni-agent-host.conf'" >/dev/null
check 'a change runs it with the new allow' allowed 192.0.2.7
check 'the revert ends reverted' root "puni-guard revert $timed 2>/dev/null | tail -1 | grep -qx 'reverted $timed'"
check 'it runs again' root 'systemctl is-active --quiet chrony'
check 'from the old allow' refused allowed 192.0.2.7
check 'which answers the agent host' allowed "$agent"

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
root 'printf "[Service]\nExecStart=/bin/sleep infinity\n" >/etc/systemd/system/puni-never-written.service && systemctl daemon-reload'
root 'systemctl start puni-never-written.service' || true
check 'the play that held it cannot start it after the revert' refused root 'systemctl is-active --quiet puni-never-written.service'
root 'printf "[Install]\nWantedBy=multi-user.target\n" >>/etc/systemd/system/puni-never-written.service && systemctl enable --quiet puni-never-written.service && systemctl daemon-reload'
root 'systemctl start puni-never-written.service' || true
check 'nor, enabled late, start it' refused root 'systemctl is-active --quiet puni-never-written.service'
echo 'until the next change, a held service a revert stopped and the play enabled late does not start at boot'
root 'systemctl reboot' || true
sleep 10
for _ in $(seq 60); do root true 2>/dev/null && break; sleep 5; done
check 'it is enabled' root 'systemctl is-enabled --quiet puni-never-written.service'
check 'and did not start' refused root 'systemctl is-active --quiet puni-never-written.service'
root 'systemctl disable --quiet puni-never-written.service; rm -f /etc/systemd/system/puni-never-written.service; systemctl daemon-reload'

echo 'a revert keeps a held service that was still starting running'
starting=cases-starting-$(date +%s)
root 'printf "[Service]\nType=oneshot\nExecStart=/bin/sleep 120\n" >/etc/systemd/system/puni-starting.service && systemctl daemon-reload && systemctl start --no-block puni-starting.service'
check 'it is activating' root 'test "$(systemctl show -p ActiveState --value puni-starting.service)" = activating'
root "puni-guard stage $starting >/dev/null && printf 'table inet puni-guard-test {\n}\n' >/var/lib/puni/guard/stage/$starting/etc/puni/nftables.d/90-guard-test.nft"
root "puni-guard change $starting 300 --path='login ops' --hold=puni-starting.service" >/dev/null
check 'the change saved it running' root "grep -Eqx 'puni-starting.service active [a-z]+ held' /var/lib/puni/guard/saved/$starting/units"
check 'the revert ends reverted' root "puni-guard revert $starting 2>/dev/null | tail -1 | grep -qx 'reverted $starting'"
check 'it still runs' root 'test "$(systemctl show -p ActiveState --value puni-starting.service)" = activating'
root 'systemctl stop puni-starting.service; rm -f /etc/systemd/system/puni-starting.service; systemctl daemon-reload'

echo 'a revert stops a held service whose file went while it ran'
gone=cases-gone-$(date +%s)
root "puni-guard stage $gone >/dev/null && printf 'table inet puni-guard-test {\n}\n' >/var/lib/puni/guard/stage/$gone/etc/puni/nftables.d/90-guard-test.nft"
root "puni-guard change $gone 300 --path='login ops' --hold=puni-gone.service" >/dev/null
root 'printf "[Service]\nExecStart=/bin/sleep infinity\n" >/etc/systemd/system/puni-gone.service && systemctl daemon-reload && systemctl start puni-gone.service && rm /etc/systemd/system/puni-gone.service && systemctl daemon-reload'
check 'systemd has no file for it, and it runs' root "systemctl show -p LoadState -p ActiveState puni-gone.service | sort | tr '\n' ' ' | grep -qx 'ActiveState=active LoadState=not-found '"
check 'the revert ends reverted' root "puni-guard revert $gone 2>/dev/null | tail -1 | grep -qx 'reverted $gone'"
check 'the service is stopped' refused root 'systemctl is-active --quiet puni-gone.service'
# So a failed case leaves no change waiting.
root "systemctl stop puni-gone.service 2>/dev/null; puni-guard revert $gone >/dev/null 2>&1" || true

echo "$failures failed"
[ "$failures" -eq 0 ]
