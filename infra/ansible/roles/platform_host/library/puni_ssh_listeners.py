#!/usr/bin/python
# Written for puni's platform_host role.
"""Reads every place the SSH server listens: its settings, its socket unit and the kernel."""

import re

from ansible.module_utils.basic import AnsibleModule

DOCUMENTATION = r"""
module: puni_ssh_listeners
short_description: Read every place the SSH server listens
description:
  - Reads the ports and addresses sshd's settings name (sshd -T), those ssh.socket listens on
    when systemd starts SSH by its socket, and the TCP sockets the kernel has listening for sshd,
    or for systemd on a port ssh.socket names. It changes nothing, so it runs in a preview too.
"""

RETURN = r"""
listeners:
  description: Each listener, as where it was read, then its address and port.
  type: list
ports:
  description: Every port SSH listens on, once each, in order.
  type: list
"""

PORT = re.compile(r"(?:^|[:\s])(\d+)$")


def port_of(address):
    match = PORT.search(address.strip())
    return int(match.group(1)) if match else None


def main():
    module = AnsibleModule(argument_spec={}, supports_check_mode=True)
    systemctl = module.get_bin_path("systemctl", required=True)
    ss = module.get_bin_path("ss", required=True)
    rc, out, err = module.run_command(["/usr/sbin/sshd", "-T"])
    if rc != 0:
        module.fail_json(msg="sshd -T could not read the SSH server's settings: %s" % err.strip())
    listeners = [
        "sshd_config %s" % line
        for line in out.splitlines()
        if line.startswith("port ") or line.startswith("listenaddress ")
    ]
    # Listen= lines such as "[::]:22 (Stream)", one per listener.
    rc, out, _ = module.run_command([systemctl, "show", "-p", "Listen", "--value", "ssh.socket"])
    socket = [line.split(" (")[0] for line in out.splitlines() if rc == 0 and line.strip()]
    listeners += ["ssh.socket %s" % address for address in socket]
    socket_ports = {port_of(address) for address in socket}
    rc, out, err = module.run_command([ss, "-Htlnp"])
    if rc != 0:
        module.fail_json(msg="ss could not list the listening sockets: %s" % err.strip())
    for line in out.splitlines():
        fields = line.split()
        if len(fields) < 6:
            continue
        local, users = fields[3], fields[-1]
        if '(("sshd' in users or ',("sshd' in users or (
            '"systemd",pid=1,' in users and port_of(local) in socket_ports
        ):
            listeners.append("kernel %s" % local)
    ports = sorted({port for port in (port_of(entry) for entry in listeners) if port})
    if not ports:
        module.fail_json(msg="no SSH listener was found: sshd -T, ssh.socket and ss name none")
    module.exit_json(changed=False, listeners=sorted(set(listeners)), ports=ports)


if __name__ == "__main__":
    main()
