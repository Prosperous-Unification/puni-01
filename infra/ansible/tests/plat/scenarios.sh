#!/usr/bin/env bash
# What the platform server's firewall admits, tried from each network of a disposable plat test VM.
# Never point this at a real server: the lockout case cuts SSH off until the guard reverts it.
#
# Usage: scenarios.sh VM [CASE...]   (every case but held_reverted when none is named)
#
# The VM must come from `puni dash ops vm up` (a plat name), have had network.sh run on it as root,
# and have been converged with the plat playbook and the vars network.sh names (private ens3 at
# its address, the controller's source address as the bastion, public pub0), with root logging in by
# the VMs' key.
#
# held_reverted checks instead a first apply whose controller was killed after the play, so its
# change was never confirmed: KILLED_ID names that change. After its timer the host answers SSH,
# and the services the play started behind the firewall are stopped and disabled.
set -euo pipefail
vm=${1:?usage: scenarios.sh VM [CASE...]}
shift
[[ $vm =~ ^t[0-9]+plat[0-9]+$ ]] || {
  echo "scenarios.sh runs on a test plat VM only, named like t1plat1; $vm is not" >&2
  exit 2
}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
here=$(cd "$(dirname "$0")" && pwd)
confirm=${PUNI_CONFIRM:-$here/../../controller/confirm}
fresh=(-F "$vms/ssh_config" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o ConnectTimeout=10)
export PUNI_SSH_ARGS="-F $vms/ssh_config"
run=$(date +%s)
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
# How many packets the test's DNAT rule for public port 80 has sent on to the pod.
forwarded80() { root "nft list chain ip test-dnat prerouting | awk '/dport 80 / { for (i = 1; i <= NF; i++) if (\$i == \"packets\") print \$(i + 1) }'"; }

# Listeners on every address of the VM, in the pod and on the public side, for ports that are not
# SSH; and what Kubernetes does for a NodePort (30080, from anywhere) and for a hostPort a
# container forwards (public 80): destination NAT to the pod. Its table is not puni's, so the
# guard leaves it.
setup() {
  root 'systemd-run --quiet --collect --unit=puni-test-listener python3 -m http.server 8081 --bind :: --directory /usr/share/doc' 2>/dev/null || true
  root 'systemd-run --quiet --collect --unit=puni-test-outside ip netns exec outside python3 -m http.server 8000 --bind 192.0.2.2 --directory /usr/share/doc' 2>/dev/null || true
  root 'systemd-run --quiet --collect --unit=puni-test-pod ip netns exec pod python3 -m http.server 8000 --bind 203.0.113.2 --directory /usr/share/doc' 2>/dev/null || true
  root "nft -f - <<'EOF'
table ip test-dnat
delete table ip test-dnat
table ip test-dnat {
  chain prerouting {
    type nat hook prerouting priority dstnat; policy accept;
    tcp dport 30080 counter dnat to 203.0.113.2:8000
    iifname \"pub0\" tcp dport 80 counter dnat to 203.0.113.2:8000
  }
}
EOF"
  sleep 1
}

case_bastion_ssh() {
  echo 'SSH from the bastion to the private address is admitted'
  check 'a fresh login from the bastion works' root true
}

case_other_private() {
  echo 'Nothing new comes in from another private address, an unlisted agent host say'
  check 'it does not reach SSH' refused lan "$(private4)" 22
  check 'it does not reach a port that is not SSH' refused lan "$(private4)" 8081
}

case_public() {
  echo 'Nothing new comes in on the public interface but its admitted ports, SSH not among them'
  check 'SSH on the public interface is dropped' refused outside 192.0.2.1 22
  check 'another port on the public interface is dropped' refused outside 192.0.2.1 8081
}

case_tailnet() {
  echo 'Nothing new comes in on the tailnet interface'
  check 'it does not reach SSH' refused tail 198.51.100.1 22
  check 'it does not reach a port that is not SSH' refused tail 198.51.100.1 8081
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

case_pods() {
  echo 'Pods reach out, through the forward chain'
  check 'a pod fetches from a server on the public side' \
    root 'ip netns exec pod curl --silent --fail --max-time 5 --output /dev/null http://192.0.2.2:8000/'
}

case_dnat() {
  echo 'A port Kubernetes forwards to a pod is reached from no network'
  check 'not from another private address' refused lan "$(private4)" 30080
  check 'not over the tailnet' refused tail 198.51.100.1 30080
  check 'not on the public interface' refused outside 192.0.2.1 30080
}

case_forwarded_public() {
  echo 'A public port that is admitted, but forwarded to a pod, is not passed on'
  local before after
  before=$(forwarded80)
  check 'public port 80, forwarded to a pod, is not answered' refused outside 192.0.2.1 80
  after=$(forwarded80)
  check "it was admitted and sent on, and the forward chain stopped it ($before, then $after packets)" \
    test "${after:-0}" -gt "${before:-0}"
}

case_lockout_reverted() {
  echo 'A firewall change that cuts the bastion off is reverted by the timer'
  local bastion id=lockout-$run stage
  bastion=$(root 'echo "${SSH_CONNECTION%% *}"')
  stage=/var/lib/puni/guard/stage/$id
  root "puni-guard stage $id && sed -i 's/ip saddr $bastion /ip saddr 192.0.2.99 /g' $stage$table"
  root "puni-guard change $id 20" >/dev/null
  local status=0
  "$confirm" "$vm" "$id" >/dev/null 2>&1 || status=$?
  check 'confirm fails: no fresh login gets through' test "$status" -ne 0
  local tries=0
  until root true 2>/dev/null || [ "$tries" -ge 12 ]; do
    tries=$((tries + 1))
    sleep 5
  done
  check 'a fresh login works again' root true
  check 'the bastion rule is back' root "nft list table inet puni-platform-host | grep -q 'ip saddr $bastion '"
  check 'its outcome is reverted' root "grep -qx reverted /var/lib/puni/guard/outcomes/$id"
}

case_held_unit() {
  echo 'A service started after a change, behind its firewall, is stopped and disabled by its revert'
  local id=held-$run unit=puni-test-held.service
  root "printf '[Service]\nExecStart=/bin/sleep infinity\n[Install]\nWantedBy=multi-user.target\n' >/etc/systemd/system/$unit && systemctl daemon-reload"
  root "puni-guard stage $id && puni-guard change $id 60 --hold=$unit --reload" >/dev/null
  root "systemctl enable --now --quiet $unit"
  root "puni-guard revert $id" >/dev/null
  check "$unit is stopped" root "! systemctl is-active --quiet $unit"
  check "$unit is disabled" root "! systemctl is-enabled --quiet $unit"
  check 'its outcome is reverted' root "grep -qx reverted /var/lib/puni/guard/outcomes/$id"
  root "rm -f /etc/systemd/system/$unit && systemctl daemon-reload"
}

case_held_reverted() {
  local id=${KILLED_ID:?held_reverted needs KILLED_ID, the change of a first apply whose controller was killed}
  echo 'A first apply whose controller was killed: after the timer SSH answers and the services behind the firewall are stopped'
  local tries=0
  while root "test -e /var/lib/puni/guard/marker" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 240 ] || break
    sleep 5
  done
  check 'a fresh login works' root true
  check 'its outcome is reverted' root "grep -qx reverted /var/lib/puni/guard/outcomes/$id"
  check "the platform server's firewall is gone, as before" root '! nft list table inet puni-platform-host >/dev/null 2>&1'
  local unit
  for unit in k3s.service caddy.service otelcol-contrib.service; do
    check "$unit is stopped and disabled" root "! systemctl is-active --quiet $unit && ! systemctl is-enabled --quiet $unit"
  done
}

all=(bastion_ssh other_private public tailnet private_ipv6 replies pods dnat forwarded_public held_unit lockout_reverted)
[ $# -gt 0 ] || set -- "${all[@]}"
[ "$*" = held_reverted ] || setup
for name in "$@"; do "case_$name"; done
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo 'every case passed'
