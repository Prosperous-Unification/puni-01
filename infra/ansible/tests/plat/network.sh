#!/usr/bin/env bash
# Run as root on a disposable plat test VM, before the play: gives it the other networks a real
# platform server sits on, so scenarios.sh can reach it from them.
#
# The VM's one interface (ens3, under QEMU's user networking) is the private one, and the address
# the controller's connections come from (the first field of $SSH_CONNECTION in a login) stands
# for the bastion. Added here:
#   pub0        a public interface; its other end, 192.0.2.2, is in the namespace "outside"
#   tailscale0  a tailnet interface; its other end, 198.51.100.2, is in the namespace "tail"
#   veth-lan    a way for the namespace "lan" to arrive on ens3 from another address of the private
#               network (host 99 of its /24, and ::99 of its IPv6 /64): what lan sends is redirected
#               into ens3, so the VM sees another private address on the private interface; replies
#               go back through veth-lan. Its name puts it in the pod class.
#   vethpod     a pod network: its other end, 203.0.113.2, is in the namespace "pod", routed
#               through the VM, which forwards
set -euo pipefail
private=ens3
address=$(ip -4 -o addr show dev "$private" | awk '{ sub("/.*", "", $4); print $4; exit }')
address6=$(ip -6 -o addr show dev "$private" scope site | awk '{ sub("/.*", "", $4); print $4; exit }')
[ -n "$address" ] && [ "${address##*.}" != 99 ] || {
  echo "network.sh needs an IPv4 address on $private that is not host 99 of its /24; it has '$address'" >&2
  exit 1
}
[ -n "$address6" ] || {
  echo "network.sh needs a site IPv6 address (fec0::/64) on $private, as QEMU's user networking gives" >&2
  exit 1
}
other=${address%.*}.99
other6=${address6%%::*}::99

pair() { # pair NAME NAMESPACE ADDRESS/PREFIX PEER_ADDRESS/PREFIX
  ip netns add "$2"
  ip link add "$1" type veth peer name peer0 netns "$2"
  ip addr add "$3" dev "$1"
  ip link set "$1" up
  ip -n "$2" link set lo up
  ip -n "$2" addr add "$4" dev peer0
  ip -n "$2" link set peer0 up
}
pair pub0 outside 192.0.2.1/24 192.0.2.2/24
pair tailscale0 tail 198.51.100.1/24 198.51.100.2/24
pair vethpod pod 203.0.113.1/24 203.0.113.2/24
ip -n pod route add default via 203.0.113.1
ip -n outside route add 203.0.113.0/24 via 192.0.2.1
sysctl -q -w net.ipv4.ip_forward=1

ip netns add lan
ip link add veth-lan type veth peer name peer0 netns lan
ip link set veth-lan up
# Frames go to veth-lan's own address, so the kernel takes them as meant for this host when they
# arrive there and keeps that once they are redirected into ens3.
mac=$(cat /sys/class/net/veth-lan/address)
ip -n lan link set lo up
ip -n lan addr add "$other/24" dev peer0
ip -n lan addr add "$other6/64" dev peer0 nodad
ip -n lan link set peer0 up
ip -n lan neigh replace "$address" lladdr "$mac" dev peer0
ip -n lan -6 neigh replace "$address6" lladdr "$mac" dev peer0
peer_mac=$(ip -n lan -br link show peer0 | awk '{ print $3 }')
tc qdisc add dev veth-lan ingress
tc filter add dev veth-lan ingress matchall action mirred ingress redirect dev "$private"
ip route add "$other/32" dev veth-lan
ip -6 route add "$other6/128" dev veth-lan
ip neigh replace "$other" lladdr "$peer_mac" dev veth-lan
ip -6 neigh replace "$other6" lladdr "$peer_mac" dev veth-lan
# Loose reverse-path checking: lan's address arrives on ens3 but is routed through veth-lan.
sysctl -q -w "net.ipv4.conf.$private.rp_filter=2" net.ipv4.conf.all.rp_filter=2
echo "private $private $address $address6; public pub0; tailnet tailscale0; pod 203.0.113.2; lan $other $other6"
