#!/usr/bin/python
# Written for puni's guard role.
"""Says whether the nftables tables the firewall's files own are loaded as those files load them."""

import json
import os
import tempfile

from ansible.module_utils.basic import AnsibleModule

DOCUMENTATION = r"""
module: puni_firewall_loaded
short_description: Say whether the firewall's own tables are loaded as its files load them
description:
  - The tables the firewall's files own are puni's (named puni*) and inet filter, which Ubuntu's
    own /etc/nftables.conf loads, which hand setups before puni's used, and which the bastion's
    file deletes as its own tables replace it.
  - Loads the firewall's file in a new, empty network namespace, over a copy of the owned tables
    loaded on the host that are not puni's (as guard loads it over them), and compares the owned
    tables there with those on the host, rule by rule in order, without the counters' values and
    the sets' elements, which traffic changes and no file says. It changes nothing, so it runs in a
    preview too, where a firewall whose files are right but which is not loaded shows as a change
    to make. On a machine without nft yet, or whose file does not load yet, it says the firewall is
    not loaded, naming why, rather than failing.
options:
  path:
    description: The file the firewall loads.
    type: str
    default: /etc/nftables.conf
"""

RETURN = r"""
loaded:
  description: Whether every owned table is loaded as the file says, and no other is.
  type: bool
differs:
  description: >-
    The tables that are missing, extra or different, as family and name; or why the file could
    not be compared.
  type: list
"""


def owned(family, name):
    """Whether the firewall's files own a table: puni's, or inet filter."""
    return str(name).startswith("puni") or (family, name) == ("inet", "filter")


def without_state(value):
    """A listed object without what traffic changes: counters' values and sets' elements."""
    if isinstance(value, dict):
        return {
            k: (None if k == "counter" else without_state(v))
            for k, v in value.items()
            if k not in ("handle", "elem")
        }
    if isinstance(value, list):
        return [without_state(v) for v in value]
    return value


def owned_tables(text):
    """Each owned table's objects, in the order nft lists them, without their state."""
    tables = {}
    for item in json.loads(text).get("nftables", []):
        ((kind, body),) = item.items()
        if kind == "metainfo":
            continue
        name = body.get("name") if kind == "table" else body.get("table")
        if not owned(body.get("family"), name):
            continue
        key = "%s %s" % (body.get("family"), name)
        tables.setdefault(key, []).append({kind: without_state(body)})
    return tables


def main():
    module = AnsibleModule(
        argument_spec={"path": {"type": "str", "default": "/etc/nftables.conf"}},
        supports_check_mode=True,
    )
    path = module.params["path"]
    # A machine the play has not set up yet, previewed: the change loads the firewall.
    nft = module.get_bin_path("nft")
    if nft is None:
        module.exit_json(changed=False, loaded=False, differs=["nft, not installed yet"])
    unshare = module.get_bin_path("unshare", required=True)
    rc, live, err = module.run_command([nft, "-j", "list", "ruleset"])
    if rc != 0:
        module.fail_json(msg="nft could not list the loaded rules: %s" % err.strip())
    have = owned_tables(live)
    # The owned tables that are not puni's, which guard does not replace but the files may delete.
    kept = []
    for key in sorted(k for k in have if not k.split(" ", 1)[1].startswith("puni")):
        rc, text, err = module.run_command([nft, "-s", "list", "table"] + key.split(" ", 1))
        if rc != 0:
            module.fail_json(msg="nft could not list the table %s: %s" % (key, err.strip()))
        kept.append(text)
    fd, before = tempfile.mkstemp(prefix="puni-firewall-loaded-")
    try:
        with os.fdopen(fd, "w") as out:
            out.write("\n".join(kept))
        rc, wanted, err = module.run_command(
            [
                unshare,
                "--net",
                "--",
                "sh",
                "-c",
                '"$0" -f "$1" && "$0" -f "$2" && "$0" -j list ruleset',
                nft,
                before,
                path,
            ]
        )
    finally:
        os.unlink(before)
    if rc != 0:
        module.exit_json(
            changed=False,
            loaded=False,
            differs=["%s, which does not load yet (%s)" % (path, (err.strip().splitlines() or ["nft gave no reason"])[-1])],
        )
    want = owned_tables(wanted)
    differs = sorted(k for k in set(have) | set(want) if have.get(k) != want.get(k))
    module.exit_json(changed=False, loaded=not differs, differs=differs)


if __name__ == "__main__":
    main()
