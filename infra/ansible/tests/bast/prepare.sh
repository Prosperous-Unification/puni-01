#!/usr/bin/env bash
# Run as root on a disposable bast test VM, before the play: gives it the private interface a real
# bastion has. The VM's one interface (ens3, under QEMU's user networking) is the public one; vpriv
# is a pair whose other end is in the namespace "privc". A reboot removes it.
set -euo pipefail
ip netns add privc 2>/dev/null || true
ip link show vpriv >/dev/null 2>&1 || ip link add vpriv type veth peer name vpeer netns privc
ip addr replace 198.51.100.1/24 dev vpriv
ip addr replace 2001:db8:9::1/64 dev vpriv nodad
ip link set vpriv up
ip -n privc addr replace 198.51.100.2/24 dev vpeer
ip -n privc link set vpeer up
