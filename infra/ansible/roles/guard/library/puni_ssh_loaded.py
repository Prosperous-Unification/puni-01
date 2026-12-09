#!/usr/bin/python
# Written for puni's guard role.
"""Says whether SSH runs with its settings files as they are on disk, as puni-guard reads it."""

from ansible.module_utils.basic import AnsibleModule

DOCUMENTATION = r"""
module: puni_ssh_loaded
short_description: Say whether SSH last read its settings files after they last changed
description:
  - Asks `puni-guard ssh-loaded`, which compares when SSH last said it listens (each start and
    reload) with when its settings files and their directory last changed. It changes nothing,
    so it runs in a preview too, where settings files that are right on disk but not loaded show
    as a change to make.
options:
  guard:
    description: The puni-guard program to ask.
    type: str
    default: /usr/local/sbin/puni-guard
"""

RETURN = r"""
loaded:
  description: Whether SSH runs with the settings files on disk.
  type: bool
why:
  description: Why not, as puni-guard says it; empty when they are loaded.
  type: str
"""


def main():
    module = AnsibleModule(
        argument_spec={"guard": {"type": "str", "default": "/usr/local/sbin/puni-guard"}},
        supports_check_mode=True,
    )
    rc, out, err = module.run_command([module.params["guard"], "ssh-loaded"])
    if rc == 0:
        module.exit_json(changed=False, loaded=True, why="")
    if rc == 1 and out.startswith("not loaded: "):
        module.exit_json(changed=False, loaded=False, why=out.strip()[len("not loaded: "):])
    module.fail_json(msg="puni-guard ssh-loaded exited %d: %s" % (rc, (err or out).strip()))


if __name__ == "__main__":
    main()
