#!/usr/bin/env bash
# The proxy server's input checks, run alone in the Ansible controller image on this machine, with
# an inventory that says what puni's says of a real node or of a test VM. No node is reached.
#
# Usage: inputs.sh IMAGE
#   IMAGE: the controller image converge builds, as puni-ansible-controller:TAG
set -euo pipefail
image=${1:?usage: inputs.sh IMAGE}
ansible=$(cd "$(dirname "$0")/../.." && pwd)
files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT
cat >"$files/play.yml" <<'PLAY'
- hosts: all
  connection: local
  gather_facts: false
  tasks:
    - ansible.builtin.include_role:
        name: '{{ role }}'
        tasks_from: inputs
PLAY
chmod 0755 "$files"
failures=0
# Runs ROLE's inputs on a node that is a test machine or not (true or false), with the vars JSON.
inputs() {
  local role=$1 test=$2 vars=$3
  printf 'all:\n  hosts:\n    m9agentproxy1:\n      puni_test_machine: %s\n' "$test" >"$files/inventory.yml"
  printf '%s' "$vars" >"$files/vars.json"
  chmod 0644 "$files/play.yml" "$files/inventory.yml" "$files/vars.json"
  docker run --rm --workdir /work -v "$ansible:/work:ro" -v "$files:/puni:ro" \
    -e ANSIBLE_CONFIG=/work/ansible.cfg "$image" ansible-playbook --inventory /puni/inventory.yml \
    /puni/play.yml --extra-vars "role=$role" --extra-vars @/puni/vars.json >"$files/out" 2>&1
}
expect() {
  local what=$1 want=$2 got=passes
  shift 2
  inputs "$@" || got=refused
  if [ "$got" = "$want" ]; then echo "  ok: $what"; else
    echo "  FAILED: $what ($got)"
    grep -A3 'fatal:' "$files/out" || tail -5 "$files/out"
    failures=$((failures + 1))
  fi
}

echo "agentgateway's OpenRouter key"
for key in puni-test-stand-in-not-a-key test-vm-stand-in-not-a-key; do
  expect "a real node refuses the stand-in $key" refused agentgateway false "{\"agentgateway_openrouter_key\": \"$key\"}"
  expect "a test VM takes the stand-in $key" passes agentgateway true "{\"agentgateway_openrouter_key\": \"$key\"}"
done
expect 'a real node takes a real key' passes agentgateway false '{"agentgateway_openrouter_key": "sk-or-v1-0123"}'

echo 'the gateway collectors'
expect 'first on 4338 and platform on 4328 pass' passes gateway_collectors false '{}'
expect 'a third collector is refused' refused gateway_collectors false \
  '{"gateway_collectors_list": [{"name": "first", "port": 4338, "local_port": 4319}, {"name": "platform", "port": 4328, "local_port": ""}, {"name": "extra", "port": 4348, "local_port": ""}]}'
expect 'a renamed collector is refused' refused gateway_collectors false \
  '{"gateway_collectors_list": [{"name": "first", "port": 4338, "local_port": 4319}, {"name": "other", "port": 4328, "local_port": ""}]}'
expect 'a collector on another port is refused' refused gateway_collectors false \
  '{"gateway_collectors_list": [{"name": "first", "port": 4339, "local_port": 4319}, {"name": "platform", "port": 4328, "local_port": ""}]}'

echo "$failures failed"
[ "$failures" -eq 0 ]
