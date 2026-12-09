#!/usr/bin/env bash
# Prints tests/baseline.json: what the test image has before any play, which every type's inventory
# allows beside its own lists. Run it on a test VM fresh from `puni dash ops vm up`, never played:
#
#   infra/ansible/tests/baseline.sh t1bast1 > infra/ansible/tests/baseline.json
#
# The test VM's own login user (ops), which cloud-init makes, is left out: on a real node it does not
# exist, and the case files allow it on a test machine alone. A unit test keeps the image named here
# the one versions.json locks, so a new image needs a new baseline.
set -euo pipefail
vm=${1:?usage: baseline.sh VM}
vms=${XDG_CACHE_HOME:-$HOME/.cache}/puni/test-vms
here=$(cd "$(dirname "$0")" && pwd)
image=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["testImage"]["version"])' "$here/../versions.json")
on_vm() { ssh -n -F "$vms/ssh_config" -o BatchMode=yes "$vm" sudo "$@"; }
on_vm test ! -e /etc/puni/node.json || {
  echo "$vm has been played on; the baseline comes from a fresh VM" >&2
  exit 1
}
# Each read on its own line, so set -e stops at any that fails.
packages=$(on_vm apt-mark showmanual)
enabled=$(on_vm systemctl list-unit-files --state=enabled --no-legend --plain)
running=$(on_vm systemctl list-units --type=service --state=running --no-legend --plain)
shells=$(on_vm cat /etc/shells)
accounts=$(on_vm getent passwd)
# A unit's instance is everything from its first @ to its suffix, as systemd reads it.
units=$(printf '%s\n%s\n' "$enabled" "$running" | awk 'NF { print $1 }' \
  | sed -E 's/^([^@]+)@.*(\.[a-z]+)$/\1@\2/' | sort -u)
# Accounts with a login shell, one /etc/shells lists, or a uid of 1000 or more, as verify counts them.
users=$(printf '%s\n' "$accounts" | python3 -c '
import sys
shells = {line.strip() for line in sys.argv[1].split("\n") if line.strip() and not line.startswith("#")}
for line in sys.stdin:
    name, _, uid, _, _, _, shell = line.rstrip("\n").split(":")
    if name != "ops" and ((shell or "/bin/sh") in shells or (int(uid) >= 1000 and int(uid) != 65534)):
        print(name)' "$shells")
tables=$(on_vm nft list tables | sed 's/^table //')
listening=$(on_vm ss --no-header --tcp --udp --listening --numeric --processes)
python3 - "$image" "$packages" "$units" "$users" "$tables" "$listening" <<'PY'
import json, re, sys
image, packages, units, users, tables, listening = sys.argv[1:]
names = lambda text: sorted({line.strip() for line in text.split("\n") if line.strip()})
seen = []
for line in listening.split("\n"):
    fields = line.split()
    if len(fields) < 5:
        continue
    local = fields[4]
    holders = re.findall(r'\("([^"]+)",pid=(\d+)', line)
    # Each holder needs its own entry, as verify judges them, but the system manager (systemd as
    # pid 1) beside the service it activates; a socket no process holds is the kernel's ("").
    held = [name for name, pid in holders if (name, pid) != ("systemd", "1")]
    processes = held or [name for name, _ in holders] or [""]
    address = re.sub(r"%.*$", "", local[: local.rfind(":")]).strip("[]")
    for process in processes:
        entry = {"protocol": fields[0], "port": int(local[local.rfind(":") + 1 :]), "process": process}
        # Loopback stays as it is; any other address is the VM's own, which differs on each node.
        if address.startswith("127.") or address in ("::1", "0.0.0.0", "::", "*"):
            entry["address"] = address
        if entry not in seen:
            seen.append(entry)
print(json.dumps({
    "image": image,
    "packages": names(packages),
    "services": names(units),
    "users": names(users),
    "nftTables": names(tables),
    "listening": sorted(seen, key=lambda e: (e["protocol"], e["port"], e.get("address", ""))),
}, indent=2))
PY
