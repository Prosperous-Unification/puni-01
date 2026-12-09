#!/bin/bash
# The bastion's loaded rule set, tried from both sides, on a disposable bast test VM converged with
# the bast playbook. Never point this at a real server: it adds network namespaces.
#
# Usage: firewall.sh VM PUBLIC PRIVATE   (the bastion's public and private interface names)
#
# On the VM, as root, it loads the deployed /etc/nftables.conf (base's table and the bastion's, as
# the play wrote them) into a namespace "fw" whose interfaces carry the bastion's own names, with
# listeners on 22 and 8080, and tries them from a public client namespace and a private one.
# MUTATE, if set, is a sed script applied to the bastion's table first, to see a case fail against
# a broken rule set; MUTATE_BASE the same for base's file; FULLSET shrinks the meters to one entry.
# Prints PASS or FAIL per case and exits 1 on any FAIL.
set -uo pipefail
if [ "${1:-}" != --on-vm ]; then
  usage='usage: firewall.sh VM PUBLIC PRIVATE'
  vm=${1:?$usage} pub=${2:?$usage} priv=${3:?$usage}
  [[ $vm =~ ^t[0-9]+bast[0-9]+$ ]] || {
    echo "firewall.sh runs on a test bastion VM only, named like t1bast1; $vm is not" >&2
    exit 2
  }
  vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
  exec ssh -F "$vms/ssh_config" -o BatchMode=yes -l root "$vm" \
    "PUB=$pub PRIV=$priv MUTATE='${MUTATE:-}' MUTATE_BASE='${MUTATE_BASE:-}' FULLSET='${FULLSET:-}' bash -s -- --on-vm" <"$0"
fi
PUB=${PUB:?} PRIV=${PRIV:?} MUTATE=${MUTATE:-} MUTATE_BASE=${MUTATE_BASE:-} FULLSET=${FULLSET:-}
fails=0
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; fails=$((fails + 1)); }
for ns in fw pubc privc2; do ip netns del $ns 2>/dev/null; done
ip netns add fw; ip netns add pubc; ip netns add privc2
ip link add "$PUB" netns fw type veth peer name c0 netns pubc
ip link add "$PRIV" netns fw type veth peer name c1 netns privc2
ip -n fw link set lo up; ip -n pubc link set lo up; ip -n privc2 link set lo up
ip -n fw addr add 192.0.2.1/24 dev "$PUB"; ip -n fw addr add 2001:db8::1/64 dev "$PUB" nodad
ip -n pubc addr add 192.0.2.2/24 dev c0; ip -n pubc addr add 192.0.2.3/24 dev c0
ip -n pubc addr add 2001:db8::2/64 dev c0 nodad; ip -n pubc addr add 2001:db8::3/64 dev c0 nodad
ip -n fw addr add 2001:db8:0:1::1/64 dev "$PUB" nodad; ip -n pubc addr add 2001:db8:0:1::2/64 dev c0 nodad
ip -n fw addr add 198.51.100.1/24 dev "$PRIV"; ip -n fw addr add 2001:db8:ff::1/64 dev "$PRIV" nodad
ip -n privc2 addr add 198.51.100.2/24 dev c1; ip -n privc2 addr add 2001:db8:ff::2/64 dev c1 nodad
for l in fw:"$PUB" fw:"$PRIV" pubc:c0 privc2:c1; do ip -n "${l%%:*}" link set "${l#*:}" up; done
work=$(mktemp -d); trap 'rm -rf "$work"; for ns in fw pubc privc2; do ip netns del $ns 2>/dev/null; done' EXIT
sed "s#include \"/etc/puni/nftables.d/\*.nft\"#include \"$work/*.nft\"#" /etc/nftables.conf > "$work/main.conf"
cp /etc/puni/nftables.d/*.nft "$work/"
[ -n "$MUTATE" ] && sed -i -e "$MUTATE" "$work/bastion.nft"
[ -n "$MUTATE_BASE" ] && sed -i -e "$MUTATE_BASE" "$work/main.conf"
[ -n "$FULLSET" ] && sed -i -e "s/size 65536/size 1/" "$work/bastion.nft"
echo "mutated: $( [ -n "$MUTATE$MUTATE_BASE" ] && { diff /etc/puni/nftables.d/bastion.nft "$work/bastion.nft"; diff <(sed "s#include \"/etc/puni/nftables.d/\*.nft\"#include \"$work/*.nft\"#" /etc/nftables.conf) "$work/main.conf"; } | grep -c '^[<>]') lines"
ip netns exec fw nft -f "$work/main.conf" || { echo "FAIL the rule set does not load"; exit 1; }
cat > "$work/listen.py" <<'EOF'
import socket, threading, sys
def serve(family, port):
    s = socket.socket(family, socket.SOCK_STREAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if family == socket.AF_INET6: s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    s.bind(('::' if family == socket.AF_INET6 else '0.0.0.0', port)); s.listen(256)
    while True:
        c, _ = s.accept()
        def echo(c):
            c.sendall(b'hello\n')
            while (d := c.recv(100)): c.sendall(d)
        threading.Thread(target=echo, args=(c,), daemon=True).start()
def udp(family):
    s = socket.socket(family, socket.SOCK_DGRAM)
    if family == socket.AF_INET6: s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    s.bind(('::' if family == socket.AF_INET6 else '0.0.0.0', 68))
    while True:
        d, a = s.recvfrom(100); s.sendto(d, a)
for f in (socket.AF_INET, socket.AF_INET6):
    for p in (22, 8080):
        threading.Thread(target=serve, args=(f, p), daemon=True).start()
    threading.Thread(target=udp, args=(f,), daemon=True).start()
threading.Event().wait()
EOF
ip netns exec fw python3 "$work/listen.py" & listener=$!
trap 'kill $listener 2>/dev/null; rm -rf "$work"; for ns in fw pubc privc2; do ip netns del $ns 2>/dev/null; done' EXIT
sleep 3
# connect NS ADDR PORT [SOURCE]: a new TCP connection gets the listener's greeting within 2 seconds.
connect() {
  ip netns exec "$1" python3 -c '
import socket, sys
a, p = sys.argv[1], int(sys.argv[2]); src = sys.argv[3] if len(sys.argv) > 3 else None
s = socket.socket(socket.AF_INET6 if ":" in a else socket.AF_INET); s.settimeout(2)
if src: s.bind((src, 0))
s.connect((a, p)); sys.exit(0 if s.recv(6) == b"hello\n" else 1)' "${@:2}" 2>/dev/null
}
# dhcp NS SOURCE ADDR: a datagram from port 67 to port 68 is answered within 2 seconds.
dhcp() {
  ip netns exec "$1" python3 -c '
import socket, sys
src, a = sys.argv[1], sys.argv[2]
s = socket.socket(socket.AF_INET6 if ":" in a else socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(2)
s.bind((src, 67)); s.sendto(b"offer", (a, 68)); sys.exit(0 if s.recv(10) == b"offer" else 1)' "${@:2}" 2>/dev/null
}
if [ -n "$FULLSET" ]; then
  connect pubc 192.0.2.1 22 192.0.2.2 && pass "IPv4: the first source fills the set of one" || fail "IPv4: the first source is refused"
  connect pubc 192.0.2.1 22 192.0.2.3 && fail "IPv4: a source beyond a full set is admitted" || pass "IPv4: a source beyond a full set is refused"
  connect pubc 2001:db8::1 22 2001:db8::2 && pass "IPv6: the first source fills the set of one" || fail "IPv6: the first source is refused"
  connect pubc 2001:db8::1 22 2001:db8:0:1::2 && fail "IPv6: a source beyond a full set is admitted" || pass "IPv6: a source beyond a full set is refused"
  echo "fails=$fails"; [ $fails = 0 ]; exit
fi
dhcp pubc 192.0.2.2 192.0.2.1 && pass "a public DHCPv4 reply is admitted" || fail "a public DHCPv4 reply is refused"
dhcp privc2 198.51.100.2 198.51.100.1 && pass "a private DHCPv4 reply is admitted" || fail "a private DHCPv4 reply is refused"
dhcp pubc 2001:db8::2 2001:db8::1 && fail "public IPv6 UDP from 67 to 68 is admitted" || pass "public IPv6 UDP from 67 to 68 is refused"
connect pubc 192.0.2.1 22 && pass "public IPv4 SSH is admitted" || fail "public IPv4 SSH is refused"
connect pubc 2001:db8::1 22 && pass "public IPv6 SSH is admitted" || fail "public IPv6 SSH is refused"
connect pubc 192.0.2.1 8080 && fail "public IPv4 port 8080 is admitted" || pass "public IPv4 port 8080 is refused"
connect pubc 2001:db8::1 8080 && fail "public IPv6 port 8080 is admitted" || pass "public IPv6 port 8080 is refused"
connect privc2 198.51.100.1 22 && fail "private IPv4 SSH is admitted" || pass "private IPv4 SSH is refused"
connect privc2 198.51.100.1 8080 && fail "private IPv4 port 8080 is admitted" || pass "private IPv4 port 8080 is refused"
connect privc2 2001:db8:ff::1 22 && fail "private IPv6 SSH is admitted" || pass "private IPv6 SSH is refused"
ip netns exec privc2 ping -c1 -W1 2001:db8:ff::1 >/dev/null && fail "private IPv6 ping is answered" || pass "private IPv6 ping is dropped"
ip netns exec privc2 ping -c1 -W1 198.51.100.1 >/dev/null && fail "private IPv4 ping is answered" || pass "private IPv4 ping is dropped"
# The rate limit: per family, one held session, then 40 rapid new connections from one address.
for family in 4 6; do
  if [ $family = 4 ]; then addr=192.0.2.1 src=192.0.2.2 other=192.0.2.3 same=; else addr=2001:db8::1 src=2001:db8::2 other=2001:db8:0:1::2 same=2001:db8::3; fi
  sleep 25  # let the earlier probes' tokens refill (burst 20 at one a second)
  ip netns exec pubc python3 -c '
import socket, sys, time, subprocess
a, src = sys.argv[1], sys.argv[2]
fam = socket.AF_INET6 if ":" in a else socket.AF_INET
held = socket.socket(fam); held.settimeout(3); held.bind((src, 0)); held.connect((a, 22)); held.recv(6)
ok = 0
for i in range(40):
    s = socket.socket(fam); s.settimeout(0.2); s.bind((src, 0))
    try:
        s.connect((a, 22)); s.recv(6); ok += 1
    except OSError: pass
    s.close()
held.sendall(b"still\n"); alive = held.recv(6) == b"still\n"
other = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
okother = 0
for i in range(10 if other else 0):
    s = socket.socket(fam); s.settimeout(0.2); s.bind((other, 0))
    try:
        s.connect((a, 22)); s.recv(6); okother += 1
    except OSError: pass
    s.close()
same = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None
oksame = 0
for i in range(10 if same else 0):
    s = socket.socket(fam); s.settimeout(0.2); s.bind((same, 0))
    try:
        s.connect((a, 22)); s.recv(6); oksame += 1
    except OSError: pass
    s.close()
print(ok, int(alive), okother, oksame)' "$addr" "$src" "$other" "$same" > "$work/rate" 2>&1
  read -r ok alive okother oksame < "$work/rate"
  if [ "${ok:-0}" -ge 18 ] && [ "${ok:-99}" -le 26 ]; then pass "IPv$family: $ok of 40 rapid connections admitted (burst 20)"; else fail "IPv$family: $ok of 40 rapid connections admitted, not about 20"; fi
  [ "${alive:-0}" = 1 ] && pass "IPv$family: the held session survives the limit" || fail "IPv$family: the held session died"
  if [ -n "$other" ]; then
    [ "${okother:-0}" = 10 ] && pass "IPv$family: another source right after gets 10 of 10 rapid connections" || fail "IPv$family: another source right after gets ${okother:-0} of 10, limited by the first's"
  fi
  if [ -n "$same" ]; then
    [ "${oksame:-10}" -le 3 ] && pass "IPv6: another address in the same /64 shares its limit (${oksame} of 10)" || fail "IPv6: another address in the same /64 gets ${oksame:-?} of 10, limited apart"
  fi
done
echo "fails=$fails"
[ $fails = 0 ]
