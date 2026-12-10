# shellcheck disable=SC2154 # the settings come from the configuration it sources
# The proxy server's one mode command (proxy plan decision 23), installed by puni's agent_proxy
# role. Do not edit here. Run it as root.
#
#   puni-agent-proxy modes                   each server's mode, and what runs
#   puni-agent-proxy set SERVER MODE [...]   choose modes: open, ask, read-only or off
#   puni-agent-proxy stop-everything         block the WireGuard port and stop Clawpatrol
#   puni-agent-proxy resume                  undo stop-everything, once Clawpatrol is probed
#   puni-agent-proxy host-keys               check the pinned host key of each server not off
#   puni-agent-proxy credentials             put the keys and pins into Clawpatrol's database
#   puni-agent-proxy check-credentials       check them there, and the dashboard's password
#   puni-agent-proxy preflight               everything Clawpatrol's guard checks before start
#
# It is the only writer of the live policy, which holds the chosen modes in its first line, so
# one rename changes both. A change renders the candidate outside the path Clawpatrol watches,
# validates it and replays its fixtures as Clawpatrol's user with no network, then closes
# access, stops Clawpatrol, puts the candidate in place and starts it again, since an open
# connection keeps its old policy: every session on every server ends for a moment, and pending
# approvals are refused. Access stays closed, across reboots too, until a probe from this server
# passes. Stop everything reads no policy, takes no mode lock and works while a run or the
# service hangs.
set -uo pipefail

config=${PUNI_AGENT_PROXY_CONFIG:-/etc/puni/agent-proxy/config}
modes_known='open ask read-only off'
modes_prefix='# puni-agent-proxy modes:'
# The tables this command loads are runtime state, named outside puni*, which guard replaces
# with what the converge's files load.
stop_lock=/run/puni-agent-proxy-stop.lock

die() {
  echo "puni-agent-proxy: $*" >&2
  exit 1
}

# Blocks the WireGuard port and stops Clawpatrol, each attempted whatever the other does, and
# says what it could not do. It needs no valid configuration: without one it uses the defaults.
cmd_stop_everything() {
  local wireguard_port=51820 service=clawpatrol stop_rules=/etc/puni/agent-proxy/stop.nft
  local failed=0
  # shellcheck source=/dev/null
  [ -r "$config" ] && . "$config" 2>/dev/null
  exec 7>"$stop_lock" && flock -w 5 7
  systemctl kill --signal=SIGKILL "$service" 2>/dev/null
  mkdir -p "$(dirname "$stop_rules")"
  cat >"$stop_rules.new" <<EOF
# Written by puni-agent-proxy stop-everything at $(date -u +%FT%TZ); 'puni-agent-proxy resume' removes it.
table inet agent-proxy-stop
delete table inet agent-proxy-stop
table inet agent-proxy-stop {
  chain input {
    type filter hook input priority filter - 20; policy accept;
    udp dport $wireguard_port drop
  }
}
EOF
  mv -f "$stop_rules.new" "$stop_rules" || failed=1
  nft -f "$stop_rules" || failed=1
  systemctl stop "$service"
  if nft list table inet agent-proxy-stop >/dev/null 2>&1; then
    echo "the WireGuard port is blocked ($stop_rules)"
  else
    echo "the WireGuard port is NOT blocked"
    failed=1
  fi
  if systemctl is-active --quiet "$service"; then
    echo "Clawpatrol is STILL running"
    failed=1
  else
    echo "Clawpatrol is stopped"
  fi
  [ "$failed" = 0 ] || die "stop-everything did not finish; see above"
}

[ "${1:-}" = stop-everything ] && {
  cmd_stop_everything
  exit $?
}

set -e
[ "$(id -u)" = 0 ] || die "run it as root"
[ -r "$config" ] || die "no configuration in $config; the agentproxy playbook writes it"
# shellcheck source=/dev/null
. "$config"
for setting in share servers reading state live clawpatrol service wireguard_port stop_rules \
  model_gateway ask_timeout known_hosts keys approved probe database; do
  [ -n "${!setting+set}" ] || die "$config sets no $setting"
done

candidate=$state/candidate
# Present while access is closed: from the start of a change until a probe passes.
closed=$state/closed
# The Clawpatrol binary and policy whose fixtures passed together, by digest.
accepted=$state/accepted
# Present only while this command starts and probes Clawpatrol; gone after a reboot.
probing=/run/puni-agent-proxy/probing

# The servers agents reach, one per line: name, address, port, the server it is reached
# through or -, and the name agents dial or -.
server_lines() { awk 'NF && $1 !~ /^#/' "$servers"; }
server_names() { server_lines | awk '{ print $1 }'; }
server_field() { server_lines | awk -v n="$1" -v f="$2" '$1 == n { print $f }'; }

# The modes the live policy holds. A server it does not name, or no live policy, is off.
modes_of() {
  local file=$1
  [ -e "$file" ] || return 0
  [ -r "$file" ] || die "can't read $file"
  head -1 "$file" | sed -n "s|^$modes_prefix ||p"
}
mode_in() {
  local chosen
  chosen=$(echo "$1" | tr ' ' '\n' | awk -F= -v n="$2" '$1 == n { print $2 }')
  echo "${chosen:-off}"
}

build_approved() { [ -s "$approved" ]; }
stopped_everything() { [ -e "$stop_rules" ]; }
digest() { if [ -e "$1" ]; then sha256sum "$1" | cut -d' ' -f1; else echo none; fi; }

say_live() {
  echo "live policy: $(digest "$live") ($live)"
  if stopped_everything; then
    echo "live: nothing; stop-everything is in force ($stop_rules)"
  elif [ -e "$closed" ]; then
    echo "live: nothing; access is closed: $(cat "$closed")"
  else
    echo "clawpatrol: $(systemctl is-active "$service" 2>/dev/null || true)"
  fi
}

# The reading commands, one per line. Each is one exact text that names its program by full
# path and holds nothing a shell or this command's rendering would read specially.
reading_commands() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in '' | '#'*) continue ;; esac
    case $line in
      /*) ;;
      *) die "reading command '$line' in $reading does not name its program by full path" ;;
    esac
    case $line in
      *[\'\"\\\|\&\;\$\`]*) die "reading command '$line' in $reading holds a quote, backslash, bar, ampersand, semicolon, dollar or backquote" ;;
    esac
    echo "$line"
  done <"$reading"
}

# host:port as Clawpatrol writes it, with an IPv6 address in brackets.
host_port() { case $1 in *:*) echo "[$1]:$2" ;; *) echo "$1:$2" ;; esac; }

# Renders the policy for the modes "$1" (name=mode ...) into $candidate, with each server's
# fixtures for its mode.
render() {
  local chosen=$1 name address port via dial mode list='' sep='' credentials='' csep='' fixture
  local tunnels_done=' ' i=0 command commands
  # Read once, here, so a command it refuses stops the render.
  commands=$(reading_commands)
  rm -rf "$candidate"
  mkdir -p "$candidate/fixtures"
  while IFS= read -r command; do
    list+="$sep'$command'"
    sep=', '
  done < <(printf '%s' "$commands" | grep -v '^$')
  list="[$list]"
  {
    echo "$modes_prefix $chosen"
    cat "$share/gateway.hcl"
    sed -e "s|@MODEL_GATEWAY@|$model_gateway|g" -e "s|@ASK_TIMEOUT@|$ask_timeout|g" \
      "$share/policy/web.hcl"
    while read -r name address port via dial; do
      mode=$(mode_in "$chosen" "$name")
      # The endpoint's hosts: the literal address first, which Clawpatrol dials (through a
      # forward, the exact target the bastion's PermitOpen lists), then the name agents dial,
      # which Clawpatrol answers in its DNS. Fixtures act as an agent, on that name.
      local host tunnel='' hosts
      hosts="\"$(host_port "$address" "$port")\""
      if [ "$dial" != - ]; then
        hosts+=", \"$dial:$port\""
        host="$dial:$port"
      else
        host=$(host_port "$address" "$port")
      fi
      if [ "$via" != - ]; then
        # Reached through another server: Clawpatrol dials it over an SSH forward through that
        # one, with the jump key.
        tunnel="ssh_port_forward.via-$via"
        case $tunnels_done in *" $via "*) ;; *)
          echo
          echo "tunnel \"ssh_port_forward\" \"via-$via\" {"
          echo "  bastion    = \"$(host_port "$(server_field "$via" 2)" "$(server_field "$via" 3)")\""
          echo '  user       = "jump"'
          echo '  credential = ssh_key.jump'
          echo '}'
          tunnels_done+="$via "
          ;;
        esac
      fi
      echo
      sed -e "s|@NAME@|$name|g" -e "s|@HOSTS@|$hosts|g" -e "s|@READING@|$list|g" \
        -e "s|@TUNNEL@|${tunnel:+tunnel = $tunnel}|g" "$share/policy/server-$mode.hcl"
      if [ "$mode" != off ]; then
        credentials+="${csep}ssh_key.$name-root"
        csep=', '
      fi
      for fixture in "$share/fixtures/$mode"/*.json; do
        [ -e "$fixture" ] || continue
        sed -e "s|@NAME@|$name|g" -e "s|@HOST@|$host|g" "$fixture" \
          >"$candidate/fixtures/$name-$mode-$(basename "$fixture")"
      done
      # Each listed reading command passes where the mode lists them.
      if [ "$mode" = ask ] || [ "$mode" = read-only ]; then
        while IFS= read -r command; do
          i=$((i + 1))
          cat >"$candidate/fixtures/$name-$mode-reading-$i.json" <<EOF
{
  "action": { "host": "$host", "ssh": { "verb": "exec", "command": "$command", "user": "root" } },
  "match": { "verdict": "allow", "rule": "$name-reading", "endpoint": "ssh.$name" }
}
EOF
        done < <(printf '%s' "$commands" | grep -v '^$')
      fi
    done < <(server_lines)
    if [ "$tunnels_done" != ' ' ]; then
      echo
      echo '# The jump key: it reaches, through the bastion, only the servers behind it (decision 7).'
      echo 'credential "ssh_key" "jump" {'
      echo '}'
    fi
    echo
    echo '# What enrolled agents may use: the model gateway, and the key of every server that is'
    echo '# not off (decision 11).'
    echo 'profile "agents" {'
    echo "  credentials = [passthrough.model-gateway${credentials:+, $credentials}]"
    echo '}'
  } >"$candidate/policy.hcl"
  for fixture in "$share"/fixtures/all/*.json; do
    sed -e "s|@MODEL_GATEWAY@|$model_gateway|g" "$fixture" \
      >"$candidate/fixtures/all-$(basename "$fixture")"
  done
  chown -R root:clawpatrol "$candidate"
  chmod -R u=rwX,g=rX,o= "$candidate"
}

# Validates the candidate and replays its fixtures with no network, as Clawpatrol's user.
check_candidate() {
  local as_clawpatrol=(unshare --net -- setpriv --reuid=clawpatrol --regid=clawpatrol --init-groups
    env HOME=/var/lib/clawpatrol "$clawpatrol")
  "${as_clawpatrol[@]}" validate "$candidate/policy.hcl" ||
    die "the candidate in $candidate does not validate; nothing changed"
  "${as_clawpatrol[@]}" test "$candidate/policy.hcl" "$candidate/fixtures" ||
    die "the candidate in $candidate fails its fixtures; nothing changed"
}

# Keeps agents out while Clawpatrol changes: the WireGuard port takes nothing but this server's
# own probe. Not kept across a reboot; the closed mark is.
hold_new_work() {
  nft -f - <<EOF
table inet agent-proxy-hold
delete table inet agent-proxy-hold
table inet agent-proxy-hold {
  chain input {
    type filter hook input priority filter - 10; policy accept;
    udp dport $wireguard_port fib saddr type != local drop
  }
}
EOF
}
release_new_work() { nft delete table inet agent-proxy-hold 2>/dev/null || true; }

close_access() { echo "$*" >"$closed"; }

# Starts Clawpatrol on the live policy and probes it. Access opens, and Clawpatrol runs from
# boot, only when the probe passes; otherwise Clawpatrol is stopped and access stays closed.
start_and_probe() {
  if ! build_approved; then
    close_access "Clawpatrol has no approved build ($approved)"
    echo "not started: Clawpatrol has no approved build ($approved); access stays closed"
    return 0
  fi
  mkdir -p "$(dirname "$probing")"
  touch "$probing"
  if ! systemctl start "$service"; then
    rm -f "$probing"
    close_access "Clawpatrol did not start on policy $(digest "$live")"
    die "Clawpatrol did not start on policy $(digest "$live"); access is closed (journalctl -u $service)"
  fi
  local why=''
  if [ -z "$probe" ]; then
    why="no probe is set ($config: probe), so what Clawpatrol allows is unknown"
  elif ! "$probe" "$live"; then
    why="the probe $probe failed"
  fi
  if [ -n "$why" ]; then
    systemctl stop "$service"
    rm -f "$probing"
    close_access "$why, on policy $(digest "$live")"
    die "$why; Clawpatrol is stopped and access is closed"
  fi
  rm -f "$closed" "$probing"
  systemctl enable --quiet "$service"
  echo "probed: Clawpatrol runs policy $(digest "$live")"
}

cmd_modes() {
  local chosen name
  chosen=$(modes_of "$live")
  for name in $(server_names); do echo "$name $(mode_in "$chosen" "$name")"; done
  say_live
}

cmd_set() {
  if [ $# -eq 0 ] || [ $(($# % 2)) -ne 0 ]; then die "usage: puni-agent-proxy set SERVER MODE [SERVER MODE ...]"; fi
  exec 9>"$state/lock"
  flock -n 9 || die "another mode run holds $state/lock; nothing changed"
  stopped_everything && die "stop-everything is in force; run 'puni-agent-proxy resume' first; nothing changed"
  local current chosen='' name mode
  current=$(modes_of "$live")
  declare -A wanted=()
  while [ $# -gt 0 ]; do
    name=$1 mode=$2
    shift 2
    server_names | grep -qxF -- "$name" || die "no server '$name' in $servers; nothing changed"
    case " $modes_known " in
      *" $mode "*) ;;
      *) die "no mode '$mode'; the modes are: $modes_known; nothing changed" ;;
    esac
    wanted[$name]=$mode
  done
  for name in $(server_names); do
    chosen+="${chosen:+ }$name=${wanted[$name]:-$(mode_in "$current" "$name")}"
  done
  render "$chosen"
  check_candidate
  trap release_new_work EXIT
  hold_new_work
  close_access "changing to policy $(digest "$candidate/policy.hcl")"
  systemctl stop "$service"
  install -m 0640 -o root -g clawpatrol "$candidate/policy.hcl" "$live.new"
  mv -f "$live.new" "$live"
  echo "$(digest "$clawpatrol") $(digest "$live")" >"$accepted"
  start_and_probe
  cmd_modes
}

cmd_resume() {
  exec 9>"$state/lock"
  flock -n 9 || die "another mode run holds $state/lock"
  trap release_new_work EXIT
  hold_new_work
  # A stop-everything that comes while this runs wins: both take this lock to change the mark.
  exec 7>"$stop_lock"
  flock 7
  stopped_everything || die "stop-everything is not in force; nothing to resume"
  close_access "resuming after stop-everything"
  rm -f "$stop_rules"
  nft delete table inet agent-proxy-stop 2>/dev/null || true
  exec 7>&-
  start_and_probe
  cmd_modes
}

# Servers not off, and the servers they are reached through.
active_servers() {
  local chosen name via
  chosen=$(modes_of "$live")
  for name in $(server_names); do
    [ "$(mode_in "$chosen" "$name")" = off ] && continue
    echo "$name"
    via=$(server_field "$name" 4)
    [ "$via" = - ] || echo "$via"
  done | sort -u
}

# Each server's pinned host key, checked by key exchange: only a server that signs with the
# pinned key gets as far as accepting the encrypted service request, which is the one line
# matched, whole. A server reached through another is checked through that one with the jump
# key, and that one is checked on its own too.
cmd_host_keys() {
  local name address port via hop failed=0 pinned out checked=0
  local ssh_args=(-F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes
    -o UserKnownHostsFile="$known_hosts" -o GlobalKnownHostsFile=/dev/null -o ConnectTimeout=10)
  for name in $(active_servers); do
    checked=1
    address=$(server_field "$name" 2) port=$(server_field "$name" 3) via=$(server_field "$name" 4)
    pinned=$address
    [ "$port" = 22 ] || pinned="[$address]:$port"
    if [ -z "$(awk -v h="$pinned" '$1 == h' "$known_hosts")" ]; then
      echo "$name: no pinned host key for $pinned in $known_hosts"
      failed=1
      continue
    fi
    local through=()
    if [ "$via" != - ]; then
      hop="$(server_field "$via" 2) $(server_field "$via" 3)"
      through=(-o "ProxyCommand=ssh ${ssh_args[*]} -o LogLevel=QUIET -o IdentitiesOnly=yes -i $keys/jump -p ${hop#* } -W %h:%p jump@${hop%% *} 2>/dev/null")
    fi
    out=$(ssh "${ssh_args[@]}" "${through[@]}" -o LogLevel=DEBUG1 -o PreferredAuthentications=none \
      -p "$port" "root@$address" true 2>&1) || true
    if echo "$out" | tr -d '\r' | grep -qx 'debug1: SSH2_MSG_SERVICE_ACCEPT received'; then
      echo "$name: proved its pinned host key$([ "$via" = - ] || echo " through $via")"
    else
      echo "$name: did not prove its pinned host key$([ "$via" = - ] || echo " through $via"): $(echo "$out" | grep -v '^debug' | tail -1)"
      failed=1
    fi
  done
  [ "$checked" = 1 ] || echo "no server is open; no host key to check"
  [ "$failed" = 0 ] || die "a host key is missing or does not match its pin"
}

# The credentials Clawpatrol logs in with: each server's root key and the jump key, with the
# pinned host key of the server each logs in to (Clawpatrol accepts any host key without one).
credential_pairs() {
  local name via
  for name in $(server_names); do
    echo "$name-root $name"
    via=$(server_field "$name" 4)
    [ "$via" = - ] || echo "jump $via"
  done | sort -u
}
pin_of() {
  local address port pinned
  address=$(server_field "$1" 2) port=$(server_field "$1" 3)
  pinned=$address
  [ "$port" = 22 ] || pinned="[$address]:$port"
  awk -v h="$pinned" '$1 == h { print $2, $3; exit }' "$known_hosts"
}
sql() { sqlite3 -bail "$@"; }

cmd_credentials() {
  [ -e "$database" ] || die "no Clawpatrol database in $database yet; it is made when Clawpatrol first starts"
  systemctl is-active --quiet "$service" && die "stop Clawpatrol first; it holds $database"
  local credential server key pin
  while read -r credential server; do
    good=1
    key=$(cat "$keys/$credential") || die "no key $keys/$credential"
    pin=$(pin_of "$server")
    [ -n "$pin" ] || die "no pinned host key for $server in $known_hosts"
    case "$key$pin" in *"'"*) die "a quote in $keys/$credential or its pin" ;; esac
    sql "$database" <<EOF
INSERT INTO credential_secrets (credential, slot, value, updated_ns) VALUES
  ('$credential', 'private_key', '$key', $(date +%s%N)),
  ('$credential', 'host_pubkey', '$pin', $(date +%s%N))
ON CONFLICT(credential, slot) DO UPDATE SET value = excluded.value, updated_ns = excluded.updated_ns;
EOF
    echo "$credential: key and $server's pinned host key put in $database"
  done < <(credential_pairs)
}

# Clawpatrol's database holds, for each server not off and each hop to it, the key made here and
# that server's pin; and a dashboard password, so the login page never offers first use.
cmd_check_credentials() {
  [ -r "$database" ] || die "no Clawpatrol database in $database; Clawpatrol has no pinned credentials"
  local failed=0 credential server held held_key public active good
  active=" $(active_servers | tr '\n' ' ') "
  if [ "$(sql -readonly "$database" "SELECT count(*) FROM dashboard_users WHERE username = 'root'")" != 1 ]; then
    echo "the dashboard has no password, so its login page would offer first use"
    failed=1
  fi
  while read -r credential server; do
    good=1
    case $active in *" $server "*) ;; *) continue ;; esac
    held=$(sql -readonly "$database" "SELECT value FROM credential_secrets WHERE credential = '$credential' AND slot = 'host_pubkey'" | awk 'NF { print $1, $2 }')
    if [ "$held" != "$(pin_of "$server")" ]; then
      echo "$credential: Clawpatrol's host key pin for $server is '${held:-none}', not the pinned one"
      good=0
      failed=1
    fi
    held_key=$(umask 077 && mktemp)
    sql -readonly "$database" "SELECT value FROM credential_secrets WHERE credential = '$credential' AND slot = 'private_key'" >"$held_key"
    public=$(ssh-keygen -y -f "$held_key" 2>/dev/null | awk '{ print $1, $2 }' || true)
    rm -f "$held_key"
    if [ "$public" != "$(awk '{ print $1, $2 }' "$keys/$credential.pub")" ]; then
      echo "$credential: Clawpatrol's key is not the one made here ($keys/$credential)"
      good=0
      failed=1
    fi
    [ "$good" = 0 ] || echo "$credential: Clawpatrol holds the key made here and $server's pin"
  done < <(credential_pairs)
  [ "$failed" = 0 ] || die "Clawpatrol's credentials are missing or unpinned"
}

# What Clawpatrol's guard checks before it starts, after the approved build.
cmd_preflight() {
  stopped_everything && die "stop-everything is in force ($stop_rules); 'puni-agent-proxy resume' ends it"
  if [ -e "$closed" ] && [ ! -e "$probing" ]; then
    die "access is closed: $(cat "$closed"); 'puni-agent-proxy set' or 'resume' opens it once a probe passes"
  fi
  [ -s "$live" ] || die "no policy in $live; 'puni-agent-proxy set' writes it"
  [ "$(cat "$accepted" 2>/dev/null)" = "$(digest "$clawpatrol") $(digest "$live")" ] ||
    die "the live policy's fixtures were not replayed with this Clawpatrol binary; run 'puni-agent-proxy set'"
  nft list table inet puni-agent-proxy >/dev/null 2>&1 ||
    die "the firewall that limits what Clawpatrol dials is not loaded"
  cmd_check_credentials
  cmd_host_keys
}

case ${1:-} in
  modes) cmd_modes ;;
  set) shift && cmd_set "$@" ;;
  resume) cmd_resume ;;
  host-keys) cmd_host_keys ;;
  credentials) cmd_credentials ;;
  check-credentials) cmd_check_credentials ;;
  preflight) cmd_preflight ;;
  *) die "usage: puni-agent-proxy modes | set SERVER MODE [...] | stop-everything | resume | host-keys | credentials | check-credentials | preflight" ;;
esac
