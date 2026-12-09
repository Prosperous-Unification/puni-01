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
packages=$(on_vm apt-mark showmanual)
units=$({
  on_vm systemctl list-unit-files --state=enabled --no-legend --plain
  on_vm systemctl list-units --type=service --state=running --no-legend --plain
} | awk '{ print $1 }' | sed -E 's/@[^.]+(\.[a-z]+)$/@\1/' | sort -u)
# Accounts with a login shell, one /etc/shells lists, or a uid of 1000 or more, as verify counts them.
users=$(on_vm getent passwd | python3 -c '
import sys
shells = {line.strip() for line in sys.argv[1].split("\n") if line.strip() and not line.startswith("#")}
for line in sys.stdin:
    name, _, uid, _, _, _, shell = line.rstrip("\n").split(":")
    if name != "ops" and (shell in shells or (int(uid) >= 1000 and int(uid) != 65534)):
        print(name)' "$(on_vm cat /etc/shells)")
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
    process = re.search(r'\("([^"]+)",pid=', line)
    address = re.sub(r"%.*$", "", local[: local.rfind(":")]).strip("[]")
    entry = {"protocol": fields[0], "port": int(local[local.rfind(":") + 1 :]), "process": process.group(1) if process else ""}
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
