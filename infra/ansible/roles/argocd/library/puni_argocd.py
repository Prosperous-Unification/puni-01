#!/usr/bin/python
# Written for puni's argocd role.
"""Installs the locked Argo CD, its viewer and the set platform, through the cluster's API alone."""

import base64
import datetime
import json
import os
import secrets
import time

DOCUMENTATION = r"""
module: puni_argocd
short_description: Install the locked Argo CD, its read-only viewer and the ApplicationSet platform
description:
  - Reads the makers' manifest, already checked against its locked checksum, and renders it as
    puni runs it - without Dex, in its namespace, every image by its locked digest, every
    container with the requests and limits it is given, every pod selecting the placement label
    and tolerating a joined server, every Service inside the cluster.
  - Refuses a rendering that leaves an image without a digest, a container without limits or a
    pod off the label, before anything reaches the cluster.
  - Applies it server-side, as its definitions exceed the size of a client-side apply, but only
    where the cluster differs, so a second run changes nothing.
  - Makes the viewer's password once, keeping it in a Secret only root on the server reads and
    its bcrypt hash where Argo CD reads it.
  - Then locks the project default, applies the project and the ApplicationSet platform, which
    reads the release files of the platform units and never deletes an Application, and the
    account the project names, which Argo CD makes the platform units' objects as.
  - In a preview it reads, and says what it would change, but changes nothing.
options:
  k3s: {description: The k3s binary, whose kubectl it runs., type: path, required: true}
  manifest: {description: The makers' manifest, as YAML., type: path, required: true}
  rendered: {description: Where the rendered manifest is kept, as JSON., type: path, required: true}
  namespace: {description: The namespace Argo CD runs in., type: str, required: true}
  images: {description: Each image the manifest names, with its locked reference by digest., type: dict, required: true}
  resources: {description: Each container by name, with its requests and limits., type: dict, required: true}
  placement: {description: "prefix, value, namespaceLabel, label and joinedTaint.", type: dict, required: true}
  settings: {description: The data each named ConfigMap holds beside the makers'., type: dict, required: true}
  dropped: {description: The prefix of the objects left out (Dex's)., type: str, required: true}
  viewer: {description: "account, and kept_in, the Secret its password is kept in.", type: dict, required: true}
  platform: {description: "repository, revision, destination, releases, units and account.", type: dict, required: true}
  timeout: {description: Seconds to wait for the workloads., type: int, default: 600}
"""

RETURN = r"""
applied:
  description: What was applied, each as the step that differed from the cluster.
  type: list
"""

FIELD_MANAGER = "puni-argocd"

CLUSTER_KINDS = {"CustomResourceDefinition", "ClusterRole", "ClusterRoleBinding", "Namespace"}

WORKLOAD_KINDS = {"Deployment", "StatefulSet"}


def pod_spec(document):
    """The pod template's spec of a workload, or None for any other object."""
    if document.get("kind") not in WORKLOAD_KINDS:
        return None
    return document.get("spec", {}).get("template", {}).get("spec")


def containers_of(spec):
    """Every container of a pod spec, its init containers first."""
    return list(spec.get("initContainers", [])) + list(spec.get("containers", []))


def render(documents, namespace, images, resources, placement, settings, dropped):
    """The makers' objects as puni runs them, its namespace first; nothing is checked here."""
    selector = placement["prefix"] + placement["label"]
    rendered = [
        {
            "apiVersion": "v1",
            "kind": "Namespace",
            "metadata": {
                "name": namespace,
                "labels": {placement["namespaceLabel"]: placement["label"]},
            },
        }
    ]
    for document in documents:
        if not document:
            continue
        document = json.loads(json.dumps(document))
        metadata = document.setdefault("metadata", {})
        if metadata.get("name", "").startswith(dropped):
            continue
        if document.get("kind") not in CLUSTER_KINDS:
            metadata["namespace"] = namespace
        if document.get("kind") == "Service":
            document.setdefault("spec", {})["type"] = "ClusterIP"
        if document.get("kind") == "Deployment":
            # Owned, so that a workload scaled to nothing is put back by the next converge.
            document.setdefault("spec", {})["replicas"] = 1
        if document.get("kind") == "ConfigMap" and metadata.get("name") in settings:
            data = dict(document.get("data") or {})
            data.update(settings[metadata["name"]])
            document["data"] = data
        spec = pod_spec(document)
        if spec is not None:
            selected = dict(spec.get("nodeSelector") or {})
            selected[selector] = placement["value"]
            spec["nodeSelector"] = selected
            tolerations = [
                one for one in spec.get("tolerations", []) if one.get("key") != placement["joinedTaint"]
            ]
            tolerations.append({"key": placement["joinedTaint"], "operator": "Exists"})
            spec["tolerations"] = tolerations
            for container in containers_of(spec):
                container["image"] = images.get(container.get("image"), container.get("image"))
                if container.get("name") in resources:
                    container["resources"] = json.loads(json.dumps(resources[container["name"]]))
        rendered.append(document)
    return rendered


def is_digest_reference(image):
    """Whether an image is named by its digest, as REPOSITORY[:TAG]@sha256:HEX."""
    _, _, digest = (image or "").partition("@sha256:")
    return len(digest) == 64 and all(character in "0123456789abcdef" for character in digest)


def refusals(rendered, locked, placement, dropped):
    """What a rendering must not hold, each said by the object at fault; none when it may run."""
    problems = []
    selector = placement["prefix"] + placement["label"]
    for document in rendered:
        name = "%s/%s" % (document.get("kind"), document.get("metadata", {}).get("name"))
        if document.get("metadata", {}).get("name", "").startswith(dropped):
            problems.append("%s is left out of the install, yet is there" % name)
        if document.get("kind") == "Service" and document.get("spec", {}).get("type") != "ClusterIP":
            problems.append("%s is published outside the cluster" % name)
        if document.get("kind") == "Ingress":
            problems.append("%s routes to it from outside the cluster" % name)
        spec = pod_spec(document)
        if spec is None:
            continue
        if (spec.get("nodeSelector") or {}).get(selector) != placement["value"]:
            problems.append("%s does not select %s=%s" % (name, selector, placement["value"]))
        if not any(
            one.get("key") == placement["joinedTaint"] and one.get("operator") == "Exists" and "effect" not in one
            for one in spec.get("tolerations", [])
        ):
            problems.append("%s does not tolerate %s" % (name, placement["joinedTaint"]))
        if spec.get("hostNetwork") or any(
            port.get("hostPort") for container in containers_of(spec) for port in container.get("ports", [])
        ):
            problems.append("%s listens on the server itself" % name)
        for container in containers_of(spec):
            image = container.get("image")
            if not is_digest_reference(image) or image not in locked:
                problems.append("%s runs %s, which is not a locked image by digest" % (name, image))
            limits = container.get("resources", {}).get("limits", {})
            if not limits.get("cpu") or not limits.get("memory"):
                problems.append("%s has a container %s without limits" % (name, container.get("name")))
    return problems


def platform_objects(namespace, platform):
    """The project default, which reads nothing and delivers nowhere; the account of the platform
    units, bound to cluster-admin; the project platform, held to the one repository and cluster and
    naming that account; and the ApplicationSet platform."""
    unit = '{{ trimSuffix ".json" .path.filename }}'
    account = platform["account"]
    return [
        # Argo CD makes default with every repository, cluster and kind allowed, and only where it is
        # missing: this takes them all away, so an Application reads puni-01 through platform alone.
        {
            "apiVersion": "argoproj.io/v1alpha1",
            "kind": "AppProject",
            "metadata": {"name": "default", "namespace": namespace},
            "spec": {
                "description": "Locked by puni: no repository, cluster or kind; the platform units use platform.",
                "sourceRepos": [],
                "destinations": [],
                "clusterResourceWhitelist": [],
            },
        },
        # Argo CD impersonates it, so it needs no token.
        {
            "apiVersion": "v1",
            "kind": "ServiceAccount",
            "metadata": {"name": account, "namespace": namespace},
            "automountServiceAccountToken": False,
        },
        {
            "apiVersion": "rbac.authorization.k8s.io/v1",
            "kind": "ClusterRoleBinding",
            "metadata": {"name": "argocd-" + account},
            "roleRef": {"apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": "cluster-admin"},
            "subjects": [{"kind": "ServiceAccount", "name": account, "namespace": namespace}],
        },
        {
            "apiVersion": "argoproj.io/v1alpha1",
            "kind": "AppProject",
            "metadata": {"name": "platform", "namespace": namespace},
            "spec": {
                "description": "The platform units, released by hand from the release files on main.",
                "sourceRepos": [platform["repository"]],
                "destinations": [{"server": platform["destination"], "namespace": "*"}],
                "clusterResourceWhitelist": [{"group": "*", "kind": "*"}],
                # A platform unit's Application names no namespace: its objects name their own.
                "destinationServiceAccounts": [
                    {
                        "server": platform["destination"],
                        "namespace": "*",
                        "defaultServiceAccount": "%s:%s" % (namespace, account),
                    }
                ],
            },
        },
        {
            "apiVersion": "argoproj.io/v1alpha1",
            "kind": "ApplicationSet",
            "metadata": {"name": "platform", "namespace": namespace},
            "spec": {
                "goTemplate": True,
                "goTemplateOptions": ["missingkey=error"],
                "generators": [
                    {
                        "git": {
                            "repoURL": platform["repository"],
                            "revision": platform["revision"],
                            "files": [{"path": platform["releases"] + "/*.json"}],
                        }
                    }
                ],
                # Never deletes an Application, and an Application deleted leaves what it deployed.
                "syncPolicy": {"applicationsSync": "create-update", "preserveResourcesOnDeletion": True},
                "template": {
                    "metadata": {"name": "platform-" + unit},
                    "spec": {
                        "project": "platform",
                        "source": {
                            "repoURL": platform["repository"],
                            "targetRevision": "{{ .commit }}",
                            "path": platform["units"] + "/" + unit,
                        },
                        "destination": {"server": platform["destination"]},
                        "syncPolicy": {
                            "automated": {"prune": False, "selfHeal": True},
                            "syncOptions": ["ServerSideApply=true"],
                        },
                    },
                },
            },
        },
    ]


def listed(objects):
    """Objects as one List, which kubectl reads from one file."""
    return json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}, indent=1, sort_keys=True) + "\n"


class Cluster(object):
    """kubectl of the server's k3s, failing the module with what it said."""

    def __init__(self, module, k3s):
        self.module = module
        self.k3s = k3s

    def run(self, args, data=None, allowed=(0,)):
        code, out, err = self.module.run_command(
            [self.k3s, "kubectl"] + list(args), data=data, binary_data=True, environ_update={"LC_ALL": "C"}
        )
        if code not in allowed:
            said = (err or out).strip().splitlines()[-3:]
            self.module.fail_json(msg="kubectl %s exited %d: %s" % (args[0], code, " | ".join(said)))
        return code, out

    def has_namespace(self, namespace):
        _, out = self.run(["get", "namespace", namespace, "--ignore-not-found", "-o", "name"])
        return bool(out.strip())

    def differs(self, path):
        """Whether applying the file server-side would change the cluster."""
        code, _ = self.run(
            ["diff", "--server-side", "--force-conflicts", "--field-manager=" + FIELD_MANAGER, "-f", path],
            allowed=(0, 1),
        )
        return code == 1

    def apply(self, path):
        self.run(["apply", "--server-side", "--force-conflicts", "--field-manager=" + FIELD_MANAGER, "-f", path])

    def get(self, namespace, kind, name):
        """An object as JSON, or None where there is none."""
        code, out = self.run(
            ["get", "--namespace", namespace, kind, name, "--ignore-not-found", "-o", "json"], allowed=(0,)
        )
        return json.loads(out) if code == 0 and out.strip() else None


def read_text(path):
    with open(path) as kept:
        return kept.read()


def write_if_changed(path, text):
    """Writes the file, root's alone, unless it holds this text already; whether it did."""
    if os.path.exists(path) and read_text(path) == text:
        return False
    descriptor = os.open(path + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as written:
        written.write(text)
    os.replace(path + ".new", path)
    return True


def wait_for(module, cluster, namespace, rendered, timeout):
    """Waits until the definitions are established and every workload has rolled out."""
    deadline = time.time() + timeout
    remaining = lambda: "--timeout=%ds" % max(1, int(deadline - time.time()))
    for document in rendered:
        if document.get("kind") == "CustomResourceDefinition":
            cluster.run(["wait", "--for=condition=Established", "crd/" + document["metadata"]["name"], remaining()])
    for document in rendered:
        if document.get("kind") in WORKLOAD_KINDS:
            target = "%s/%s" % (document["kind"].lower(), document["metadata"]["name"])
            cluster.run(["rollout", "status", "--namespace", namespace, target, remaining()])


def ensure_viewer(module, cluster, namespace, viewer):
    """Makes the viewer's password once, and gives Argo CD its hash; whether it changed anything."""
    account, kept_in = viewer["account"], viewer["kept_in"]
    held = cluster.get(namespace, "secret", kept_in)
    stored = (held or {}).get("data", {}).get("password")
    argocd_secret = cluster.get(namespace, "secret", "argocd-secret") or {}
    hashed = "accounts.%s.password" % account in argocd_secret.get("data", {})
    if stored and hashed:
        return False
    if module.check_mode:
        return True
    password = base64.b64decode(stored).decode() if stored else secrets.token_urlsafe(24)
    if not stored:
        secret = {
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": {
                "name": kept_in,
                "namespace": namespace,
                "labels": {"app.kubernetes.io/part-of": "argocd"},
            },
            "type": "Opaque",
            "data": {"password": base64.b64encode(password.encode()).decode()},
        }
        cluster.run(["create", "-f", "-"], data=json.dumps(secret))
    # The password reaches Argo CD's own bcrypt on its standard input, never on a command line here.
    _, out = cluster.run(
        [
            "exec",
            "--namespace",
            namespace,
            "-i",
            "deployment/argocd-server",
            "-c",
            "argocd-server",
            "--",
            "sh",
            "-c",
            'read -r p; exec argocd account bcrypt --password "$p"',
        ],
        data=password + "\n",
    )
    digest = out.strip()
    if not digest.startswith("$2"):
        module.fail_json(msg="argocd account bcrypt gave no bcrypt hash for the viewer")
    patch = {
        "stringData": {
            "accounts.%s.password" % account: digest,
            "accounts.%s.passwordMtime" % account: datetime.datetime.now(datetime.timezone.utc).strftime(
                "%Y-%m-%dT%H:%M:%SZ"
            ),
        }
    }
    cluster.run(
        ["patch", "--namespace", namespace, "secret", "argocd-secret", "--type", "merge", "--patch-file", "/dev/stdin"],
        data=json.dumps(patch),
    )
    return True


def load_manifest(module, path):
    """The manifest's documents; PyYAML is part of every Ubuntu server, as cloud-init and netplan use it."""
    try:
        import yaml
    except ImportError:
        module.fail_json(msg="python3-yaml is missing on this server, and the role reads Argo CD's manifest with it")
    loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
    with open(path) as source:
        return [document for document in yaml.load_all(source, Loader=loader) if document]


def main():
    from ansible.module_utils.basic import AnsibleModule

    module = AnsibleModule(
        argument_spec={
            "k3s": {"type": "path", "required": True},
            "manifest": {"type": "path", "required": True},
            "rendered": {"type": "path", "required": True},
            "namespace": {"type": "str", "required": True},
            "images": {"type": "dict", "required": True},
            "resources": {"type": "dict", "required": True},
            "placement": {"type": "dict", "required": True},
            "settings": {"type": "dict", "required": True},
            "dropped": {"type": "str", "required": True},
            "viewer": {"type": "dict", "required": True},
            "platform": {"type": "dict", "required": True},
            "timeout": {"type": "int", "default": 600},
        },
        supports_check_mode=True,
    )
    params = module.params
    namespace = params["namespace"]
    rendered = render(
        load_manifest(module, params["manifest"]),
        namespace,
        params["images"],
        params["resources"],
        params["placement"],
        params["settings"],
        params["dropped"],
    )
    problems = refusals(rendered, set(params["images"].values()), params["placement"], params["dropped"])
    if problems:
        module.fail_json(msg="the rendered Argo CD may not run: " + "; ".join(problems))
    cluster = Cluster(module, params["k3s"])
    applied = []
    install = params["rendered"]
    if module.check_mode:
        if not os.path.exists(install) or read_text(install) != listed(rendered):
            module.exit_json(changed=True, applied=["rendered", "install"])
    elif write_if_changed(install, listed(rendered)):
        applied.append("rendered")
    # A diff of objects in a namespace that does not exist yet fails: a first install differs.
    if not cluster.has_namespace(namespace) or cluster.differs(install):
        applied.append("install")
        if module.check_mode:
            module.exit_json(changed=True, applied=applied)
        cluster.apply(install)
    if not module.check_mode:
        wait_for(module, cluster, namespace, rendered, params["timeout"])
    if ensure_viewer(module, cluster, namespace, params["viewer"]):
        applied.append("viewer")
    platform = install.rsplit(".", 1)[0] + "-platform.json"
    text = listed(platform_objects(namespace, params["platform"]))
    if module.check_mode:
        unchanged = os.path.exists(platform) and read_text(platform) == text
        if not unchanged or cluster.differs(platform):
            applied.append("platform")
    else:
        write_if_changed(platform, text)
        if cluster.differs(platform):
            applied.append("platform")
            cluster.apply(platform)
    module.exit_json(changed=bool(applied), applied=applied)


if __name__ == "__main__":
    main()
