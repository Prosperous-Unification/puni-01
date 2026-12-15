#!/usr/bin/python
# Written for puni's k3s_server role.
"""Gives each server of the cluster exactly the placement labels it is handed, and no other."""

import json
import time

DOCUMENTATION = r"""
module: puni_node_labels
short_description: Set the placement labels of every server in the cluster
description:
  - Reads every node of the cluster and gives each the labels PREFIX+WORD=VALUE for the words it is
    handed, taking off each other label that starts with PREFIX. A node it is handed nothing for
    holds none. No label without the prefix is read or changed.
  - Before any change, refuses to take a label off a node that holds a claim of it, a volume claim
    in a namespace whose NAMESPACE_LABEL is that word, bound to that node.
  - Once a label is taken off a node, deletes that node's pods that select it, so their
    controllers make them again where the label now is, or leave them waiting for it.
  - In a preview it reads, and says what it would change, but changes nothing.
options:
  k3s: {description: The k3s binary, whose kubectl it runs., type: path, required: true}
  prefix: {description: What every placement label starts with., type: str, required: true}
  value: {description: The value of every placement label., type: str, required: true}
  namespace_label: {description: The label naming the placement word of a namespace., type: str, required: true}
  nodes: {description: Each node by name with the words it holds., type: dict, required: true}
  wait_for: {description: A node to wait for until it has registered., type: str, required: true}
  timeout: {description: Seconds to wait for it., type: int, default: 180}
"""

RETURN = r"""
labels:
  description: Each node with the placement labels it holds afterwards.
  type: dict
restarted:
  description: Each pod deleted, as NAMESPACE/NAME, because a label it selects was taken off its node.
  type: list
"""


def placement_labels(labels, prefix):
    """The labels of a node that start with the prefix: the only ones read or changed."""
    return {key: value for key, value in labels.items() if key.startswith(prefix)}


def label_changes(current, wanted, prefix, value):
    """Per node of the cluster, the labels to set and those to take off; nodes with neither are left out."""
    changes = {}
    for node in sorted(current):
        have = placement_labels(current[node], prefix)
        want = {prefix + word: value for word in wanted.get(node, [])}
        add = {key: want[key] for key in sorted(want) if have.get(key) != want[key]}
        remove = sorted(key for key in have if key not in want)
        if add or remove:
            changes[node] = {"add": add, "remove": remove}
    return changes


def missing_nodes(current, wanted):
    """The nodes handed labels that are not in the cluster."""
    return sorted(node for node in wanted if node not in current)


def label_arguments(node, change):
    """kubectl's arguments that make one node's change."""
    return (
        ["label", "node", node, "--overwrite"]
        + ["%s=%s" % (key, value) for key, value in change["add"].items()]
        + ["%s-" % key for key in change["remove"]]
    )


def held_claims(changes, namespaces, claims, prefix, namespace_label):
    """Each label to be taken off a node that holds a claim of it, as NODE, LABEL and the claim."""
    words = {
        item["metadata"]["name"]: item["metadata"].get("labels", {}).get(namespace_label)
        for item in namespaces
    }
    held = []
    for claim in claims:
        metadata = claim["metadata"]
        node = metadata.get("annotations", {}).get("volume.kubernetes.io/selected-node")
        word = words.get(metadata["namespace"])
        if node in changes and word is not None and prefix + word in changes[node]["remove"]:
            held.append((node, prefix + word, "%s/%s" % (metadata["namespace"], metadata["name"])))
    return sorted(held)


def pods_to_restart(changes, pods):
    """The pods, as NAMESPACE/NAME, on a node that lost a label they select."""
    restart = []
    for pod in pods:
        node = pod.get("spec", {}).get("nodeName")
        selected = pod.get("spec", {}).get("nodeSelector") or {}
        if node in changes and any(key in selected for key in changes[node]["remove"]):
            restart.append("%s/%s" % (pod["metadata"]["namespace"], pod["metadata"]["name"]))
    return sorted(restart)


def shown(labels, prefix):
    return "".join(
        "%s: %s\n" % (node, " ".join("%s=%s" % item for item in sorted(placement_labels(labels[node], prefix).items())))
        for node in sorted(labels)
    )


def main():
    from ansible.module_utils.basic import AnsibleModule

    module = AnsibleModule(
        argument_spec={
            "k3s": {"type": "path", "required": True},
            "prefix": {"type": "str", "required": True},
            "value": {"type": "str", "required": True},
            "namespace_label": {"type": "str", "required": True},
            "nodes": {"type": "dict", "required": True},
            "wait_for": {"type": "str", "required": True},
            "timeout": {"type": "int", "default": 180},
        },
        supports_check_mode=True,
    )
    params = module.params
    prefix = params["prefix"]

    def kubectl(*arguments):
        rc, out, err = module.run_command([params["k3s"], "kubectl"] + list(arguments))
        if rc != 0:
            module.fail_json(msg="k3s kubectl %s failed: %s" % (" ".join(arguments), err.strip()))
        return out

    def items(*arguments):
        return json.loads(kubectl(*arguments))["items"]

    deadline = time.monotonic() + params["timeout"]
    while True:
        current = {
            item["metadata"]["name"]: item["metadata"].get("labels", {})
            for item in items("get", "nodes", "-o", "json")
        }
        if params["wait_for"] in current or time.monotonic() > deadline:
            break
        time.sleep(3)
    missing = missing_nodes(current, params["nodes"])
    if missing:
        module.fail_json(
            msg="%s %s handed placement labels but not in the cluster: no node of that name has registered"
            % (", ".join(missing), "is" if len(missing) == 1 else "are")
        )
    changes = label_changes(current, params["nodes"], prefix, params["value"])
    if any(change["remove"] for change in changes.values()):
        held = held_claims(
            changes,
            items("get", "namespaces", "-o", "json"),
            items("get", "persistentvolumeclaims", "--all-namespaces", "-o", "json"),
            prefix,
            params["namespace_label"],
        )
        if held:
            module.fail_json(
                msg="a label is not taken off a server that holds a claim of it: "
                + "; ".join("%s keeps %s, as it holds %s" % entry for entry in held)
            )
    after = {
        node: dict(
            [(key, value) for key, value in current[node].items() if key not in changes.get(node, {}).get("remove", [])]
            + list(changes.get(node, {}).get("add", {}).items())
        )
        for node in current
    }
    restarted = []
    if changes and not module.check_mode:
        for node, change in changes.items():
            kubectl(*label_arguments(node, change))
        restarted = pods_to_restart(changes, items("get", "pods", "--all-namespaces", "-o", "json"))
        for pod in restarted:
            namespace, name = pod.split("/", 1)
            kubectl("delete", "pod", "--namespace", namespace, name, "--wait=false")
    module.exit_json(
        changed=bool(changes),
        labels={node: placement_labels(after[node], prefix) for node in after},
        restarted=restarted,
        diff={"before": shown(current, prefix), "after": shown(after, prefix)},
    )


if __name__ == "__main__":
    main()
