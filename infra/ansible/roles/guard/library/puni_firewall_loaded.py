#!/usr/bin/python
# Written for puni's guard role.
"""Says whether the nftables tables a change owns are loaded as the firewall's files load them."""

import json

from ansible.module_utils.basic import AnsibleModule

DOCUMENTATION = r"""
module: puni_firewall_loaded
short_description: Say whether the tables a change owns are loaded as the firewall's files load them
description:
  - The tables a change owns are puni's (named puni*) and those the play declares (guard_tables),
    such as inet filter on the bastion, which its file deletes as its own tables replace it. Any
    other table is not compared.
  - Loads the firewall's file in a new, empty network namespace, over a copy of the owned tables
    loaded on the host that are not puni's (as guard loads it over them), given on its input, and
    compares the owned tables there with those on the host, rule by rule in order, without their
    handles and without the members of the sets traffic fills (dynamic_sets), which no file says.
    Every other set keeps its members and every rule its expressions. It changes nothing and
    writes no file, so it runs in a preview too, where a firewall whose files are right but which
    is not loaded shows as a change to make. On a machine without nft yet, or whose file does not
    load yet, it says the firewall is not loaded, naming why, rather than failing.
options:
  path:
    description: The file the firewall loads.
    type: str
    default: /etc/nftables.conf
  tables:
    description: The tables besides puni's that the change owns, each "FAMILY NAME".
    type: list
    elements: str
    default: []
  dynamic_sets:
    description: The sets of owned tables that traffic fills, each "FAMILY TABLE SET".
    type: list
    elements: str
    default: []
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


def without_handles(value):
    """A listed object without its handles, which differ between any two loads."""
    if isinstance(value, dict):
        return {k: without_handles(v) for k, v in value.items() if k != "handle"}
    if isinstance(value, list):
        return [without_handles(v) for v in value]
    return value


def owned_tables(text, owned, filled):
    """Each owned table's objects, in the order nft lists them, without what traffic changes."""
    tables = {}
    for item in json.loads(text).get("nftables", []):
        ((kind, body),) = item.items()
        if kind == "metainfo":
            continue
        name = body.get("name") if kind == "table" else body.get("table")
        family = body.get("family")
        if not (str(name).startswith("puni") or "%s %s" % (family, name) in owned):
            continue
        body = without_handles(body)
        if kind == "set" and "%s %s %s" % (family, name, body.get("name")) in filled:
            body.pop("elem", None)
        tables.setdefault("%s %s" % (family, name), []).append({kind: body})
    return tables


def main():
    module = AnsibleModule(
        argument_spec={
            "path": {"type": "str", "default": "/etc/nftables.conf"},
            "tables": {"type": "list", "elements": "str", "default": []},
            "dynamic_sets": {"type": "list", "elements": "str", "default": []},
        },
        supports_check_mode=True,
    )
    path = module.params["path"]
    owned = set(module.params["tables"])
    filled = set(module.params["dynamic_sets"])
    # A machine the play has not set up yet, previewed: the change loads the firewall.
    nft = module.get_bin_path("nft")
    if nft is None:
        module.exit_json(changed=False, loaded=False, differs=["nft, not installed yet"])
    unshare = module.get_bin_path("unshare", required=True)
    # Stateless: no counter's or quota's values.
    rc, live, err = module.run_command([nft, "-s", "-j", "list", "ruleset"])
    if rc != 0:
        module.fail_json(msg="nft could not list the loaded rules: %s" % err.strip())
    have = owned_tables(live, owned, filled)
    # The owned tables that are not puni's, which guard does not replace but the files may delete.
    kept = []
    for key in sorted(k for k in have if not k.split(" ", 1)[1].startswith("puni")):
        rc, text, err = module.run_command([nft, "-s", "list", "table"] + key.split(" ", 1))
        if rc != 0:
            module.fail_json(msg="nft could not list the table %s: %s" % (key, err.strip()))
        kept.append(text)
    script = '"$0" -f "$1" && "$0" -s -j list ruleset'
    if kept:
        script = '"$0" -f - && ' + script
    rc, wanted, err = module.run_command(
        [unshare, "--net", "--", "sh", "-c", script, nft, path],
        data="\n".join(kept) if kept else None,
    )
    if rc != 0:
        module.exit_json(
            changed=False,
            loaded=False,
            differs=["%s, which does not load yet (%s)" % (path, (err.strip().splitlines() or ["nft gave no reason"])[-1])],
        )
    want = owned_tables(wanted, owned, filled)
    differs = sorted(k for k in set(have) | set(want) if have.get(k) != want.get(k))
    module.exit_json(changed=False, loaded=not differs, differs=differs)


if __name__ == "__main__":
    main()
