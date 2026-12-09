#!/usr/bin/python
# Written for puni's guard role.
"""Says whether puni's loaded nftables tables are what the firewall's files load."""

import json

from ansible.module_utils.basic import AnsibleModule

DOCUMENTATION = r"""
module: puni_firewall_loaded
short_description: Say whether puni's loaded nftables tables are what the firewall's files load
description:
  - Loads the firewall's file in a new, empty network namespace and compares the tables named
    puni* there with those loaded on the host, rule by rule in order. It changes nothing, so it
    runs in a preview too, where a firewall whose files are right but which is not loaded shows
    as a change to make. On a machine without nft yet, or whose file does not load yet, it says
    the firewall is not loaded, naming why, rather than failing.
options:
  path:
    description: The file the firewall loads.
    type: str
    default: /etc/nftables.conf
"""

RETURN = r"""
loaded:
  description: Whether every puni table is loaded as the file says, and no other is.
  type: bool
differs:
  description: >-
    The tables that are missing, extra or different, as family and name; or why the file could
    not be compared.
  type: list
"""


def puni_tables(text):
    """Each puni table's objects, in the order nft lists them, without their handles."""
    tables = {}
    for item in json.loads(text).get("nftables", []):
        ((kind, body),) = item.items()
        if kind == "metainfo":
            continue
        name = body.get("name") if kind == "table" else body.get("table")
        if not str(name).startswith("puni"):
            continue
        key = "%s %s" % (body.get("family"), name)
        tables.setdefault(key, []).append(
            {kind: {k: v for k, v in body.items() if k != "handle"}}
        )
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
    rc, wanted, err = module.run_command(
        [unshare, "--net", "--", "sh", "-c", '"$0" -f "$1" && "$0" -j list ruleset', nft, path]
    )
    if rc != 0:
        module.exit_json(
            changed=False,
            loaded=False,
            differs=["%s, which does not load yet (%s)" % (path, (err.strip().splitlines() or ["nft gave no reason"])[-1])],
        )
    have, want = puni_tables(live), puni_tables(wanted)
    differs = sorted(k for k in set(have) | set(want) if have.get(k) != want.get(k))
    module.exit_json(changed=False, loaded=not differs, differs=differs)


if __name__ == "__main__":
    main()
