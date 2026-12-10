# Written by puni's guard role. Do not edit.
#
# Changes SSH, the firewall, the keys that open SSH and the services that carry it, so that a
# change that locks people out is undone. A play stages the files it wants under its own change id
# (stage/ID: /etc/x as stage/ID/etc/x, with the owner and mode it wants; a path to remove as an
# empty stage/ID/etc/x.puni-guard-absent), in a tree that `stage` starts as a copy of the live
# files plays staged before, and declares the services that go with them; `change` installs it all
# in one bounded operation, holding the lock throughout:
#
#   lock, save what it may change (each path, each loaded table the change owns, the firewall's
#   and each declared service's state, SSH's listeners and how SSH is started), arm a revert
#   timer and enable a revert unit that runs at boot, write the marker, install the files, apply
#   SSH's settings when they changed, then load the firewall, set the services, and unlock.
#
# A change is made only while SSH runs with its settings files as they are (none changed since
# sshd read them, and its socket listens as they ask), and only when they let root log in: a revert
# comes back to them.
#
# Each step of a change is a phase on disk: applying while it is made, applied once all of it
# was, reverting once its revert began. `confirm` keeps only an applied change; one left applying
# (its operation died) is reverted at once. A revert, by the timer, at boot or on request, takes
# the same lock and acts only while the marker names the change it was armed for (at boot: any
# change). It stops what the change started while its files are still there, puts the files back,
# makes the saved firewall tables the loaded ones (last, too, and checks them), puts SSH and the
# services back, and runs every step even when one fails; it clears the marker only once all of
# them worked, and until then the timer's service runs it again. Each change id ends with an
# outcome on disk (unchanged, kept or reverted), written before the marker goes, which `confirm`
# answers from. No change is made, and no change id is taken as unchanged, while another change's
# marker exists.
#
# Usage:
#   puni-guard stage ID
#   puni-guard change ID TIMEOUT_SECONDS [--path=PATH]... [--unit=UNIT]... [--hold=UNIT]... [--reload]
#                     [--connection=CONNECTION] [--table=TABLE]... [--dynamic-set=SET]...
#     PATH  "login USER": a login by one of USER's keys that must work; "jump HOST:PORT": a forward
#           to HOST:PORT that the jump user must still make, by one of the jump user's keys
#     UNIT  "NAME.service started|stopped enabled|disabled [FILE...]": a service the change sets,
#           restarted when one of its files changes; a revert puts it back as it was
#   --hold=NAME.service: a service the play starts after the change, behind its firewall; a
#     revert stops and disables it when it was not running before, and keeps it from starting,
#     at boot too, until the next change, and leaves it be otherwise
#   --reload: the loaded firewall differs from its files, so the change is made even when no
#     file and no service differs
#   CONNECTION  "host=H,addr=A,laddr=L,lport=P": the connection root's fresh login comes over, as
#     `sshd -C` takes it without the user (default: this command's own SSH_CONNECTION); a change
#     to SSH checks root's login over it, before and after
#   TABLE  "FAMILY NAME": a loaded table besides puni's (named puni*) that the change owns: saved,
#     and put back by a revert. A table no change declares is never touched by a revert
#   SET  "FAMILY TABLE SET": a set of an owned table that traffic fills (a meter's), whose members
#     a snapshot leaves out; every other set keeps its members
#   puni-guard confirm ID
#   puni-guard revert ID|--boot
#   puni-guard status
#   puni-guard sshd-settings ID CONNECTION
#     what `sshd -T -C CONNECTION` says SSH would run with once the files staged under ID are in
#   puni-guard ssh-loaded
#     whether SSH runs with its settings files as they are: "loaded", or exit 1 saying why not
set -euo pipefail
umask 022

state=/var/lib/puni/guard
stages=$state/stage
saves=$state/saved
outcomes=$state/outcomes
expiring=$state/expiring
marker=$state/marker
phase_file=$state/phase
log=$state/log
# The digest of SSH's settings files as SSH last read them, when guard had it read them, and when.
ssh_record=$state/ssh-loaded
lock=/run/puni-guard.lock
boot_unit=puni-guard-boot.service
timer_prefix=puni-guard-revert
absent_suffix=.puni-guard-absent
# A drop-in that keeps a service from starting: in /run, for this boot, written by a revert at boot
# for a service that was not enabled before the change; in /etc, across boots, written by a live
# revert for a held service that was not running, which the play may still enable. The next change
# removes both.
held_drop_in=puni-guard-held.conf

die() {
  echo "puni-guard: $*" >&2
  exit 1
}

note() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >>"$log"; }

# Every outside program runs bounded, so no step holds the lock for ever.
bounded() { timeout --kill-after=10 "${PUNI_GUARD_STEP_SECONDS:-90}" "$@"; }

take_lock() {
  exec 9>"$lock"
  flock --wait "$1" 9 || die "another guarded operation held $lock for $1 seconds"
}

# A seam for the tests on a disposable host: stop at a named point, so a test can kill the
# operation there or let its timer run out.
pause_at() {
  if [ "${PUNI_GUARD_PAUSE_AT:-}" = "$1" ]; then sleep "${PUNI_GUARD_PAUSE_SECONDS:-30}"; fi
}

valid_id() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,63}$ ]] || die "the change id '$1' is not letters, digits and -"; }

marked_id() { head -n 1 "$marker"; }

# Writes a file whole, then syncs, so a crash leaves the old or the new one; fails when any step
# does, even where the caller tests it.
write_synced() {
  local path=$1
  cat >"$path.new" || return 1
  bounded sync "$path.new" || return 1
  mv -T "$path.new" "$path" || return 1
  bounded sync "$(dirname "$path")" || return 1
}

outcome_of() { cat "$outcomes/$1" 2>/dev/null || true; }
phase_of() { cat "$phase_file" 2>/dev/null || true; }
set_phase() { echo "$1 $2" | write_synced "$phase_file"; }

# A user's home, as the password database says.
home_of() { getent passwd "$1" | cut -d: -f6; }

# ---- what a change would do -------------------------------------------------------------------

# Each staged entry, as "PATH" (a file to install) or "PATH absent" (a path to remove). A removal
# staged at a path wins over a file staged there.
staged_entries() {
  (cd "$1" && find . -type f -printf '/%P\n') | sort | awk -v suffix="$absent_suffix" '
    {
      path = $0
      if (length(path) > length(suffix) && substr(path, length(path) - length(suffix) + 1) == suffix) {
        path = substr(path, 1, length(path) - length(suffix))
        gone[path] = 1
      }
      if (!(path in seen)) { seen[path] = 1; order[++n] = path }
    }
    END { for (i = 1; i <= n; i++) print order[i] (order[i] in gone ? " absent" : "") }'
}

# An entry is pending unless the live path is already as staged: absent, or a plain file (not a
# link) with the same content, mode, owner and group.
entry_pending() {
  local stage=$1 path=$2 kind=$3
  if [ "$kind" = absent ]; then
    [ -e "$path" ] || [ -L "$path" ]
    return
  fi
  [ -f "$path" ] && [ ! -L "$path" ] || return 0
  cmp -s "$stage$path" "$path" || return 0
  [ "$(stat -c '%a %u %g' "$stage$path")" != "$(stat -c '%a %u %g' "$path")" ]
}

unit_active() { systemctl is-active --quiet "$1"; }
# Running in any form: `is-active` fails for one still starting, as k3s is for minutes.
unit_running() {
  case $(systemctl show --property=ActiveState --value -- "$1") in
    active | activating | reloading) return 0 ;;
    *) return 1 ;;
  esac
}
unit_enabled() { systemctl is-enabled --quiet "$1" 2>/dev/null; }

# ---- SSH ---------------------------------------------------------------------------------------

# SSH's settings: each entry under /etc/ssh (or under DIR, laid out as /etc/ssh is) but the host
# keys and the client's settings, as paths relative to it, in order.
ssh_settings_entries() {
  (cd "${1:-/etc/ssh}" && find . -mindepth 1 \( -name 'ssh_host_*' -o -name ssh_config -o -name ssh_config.d \) -prune -o -printf '%P\n') | LC_ALL=C sort
}

# Fails, saying why, when SSH's settings reach outside /etc/ssh: a link that leads out of it, or an
# Include that names a path outside it. guard could neither keep a copy of them nor see them change.
ssh_settings_contained() {
  local path target word
  while IFS= read -r path; do
    [ -L "/etc/ssh/$path" ] || continue
    target=$(realpath -m -- "/etc/ssh/$path")
    if [[ $target != /etc/ssh/* ]]; then
      echo "/etc/ssh/$path links to $target, outside /etc/ssh"
      return 1
    fi
  done < <(ssh_settings_entries)
  while read -r word; do
    if [[ $word == /* && $word != /etc/ssh/* ]]; then
      echo "an Include in SSH's settings names $word, outside /etc/ssh"
      return 1
    fi
  done < <(cat /etc/ssh/sshd_config /etc/ssh/sshd_config.d/* 2>/dev/null | awk 'tolower($1) == "include" { for (i = 2; i <= NF; i++) print $i }')
}

# One digest of SSH's settings: each entry's name, kind, mode, owner, and link target or content.
ssh_settings_digest() {
  (
    cd /etc/ssh || exit 1
    ssh_settings_entries | while IFS= read -r path; do
      stat -c '%n %F %a %u %g' -- "$path" || exit 1
      if [ -L "$path" ]; then readlink -- "$path"; elif [ -f "$path" ]; then sha256sum <"$path" || exit 1; fi
    done
  ) | sha256sum | cut -d' ' -f1
}

# Has SSH read its settings by running the command given, and records what it read: their digest,
# the same before and after, so files that changed meanwhile are never taken as read.
ssh_read_settings() {
  local before after
  before=$(ssh_settings_digest) || return 1
  "$@" || return 1
  after=$(ssh_settings_digest) || return 1
  if [ "$before" != "$after" ]; then
    rm -f "$ssh_record"
    echo "puni-guard: SSH's settings files changed while SSH read them" >&2
    return 1
  fi
  ssh_record_now "$after"
}

# Records that SSH runs with the settings whose digest is given, as of now.
ssh_record_now() { echo "$1 $(date +%s.%N)" | write_synced "$ssh_record"; }

# The entries of SSH's settings that changed (their inode, so a file put back as it was counts)
# after the time given, in seconds since the epoch, as /etc/ssh paths on one line.
ssh_settings_newer() {
  local since=$1 list
  list=$(cd /etc/ssh && ssh_settings_entries | xargs -r -d '\n' stat -c '%.9Z %n' --) || return 1
  awk -v since="$since" '$1 > since { $1 = ""; print "/etc/ssh/" substr($0, 2) }' <<<"$list" | paste -sd' '
}

# When the running sshd started, in seconds since the epoch: it read its settings then, and again
# only when it reloads.
sshd_started() {
  local started
  started=$(systemctl show -p ExecMainStartTimestamp --value --timestamp=us+utc ssh.service) && [ -n "$started" ] || return 1
  date -d "${started#* }" +%s.%N
}

# The SSH server's listeners as sshd and its socket unit say them, to see whether a change moves
# them: the socket must then be bound again, as reloading sshd does not.
ssh_listeners() {
  {
    bounded /usr/sbin/sshd -T 2>/dev/null | grep -E '^(port|listenaddress) ' | sort || true
    systemctl show -p Listen --value ssh.socket 2>/dev/null || true
  } | tr '\n' ' '
}

# The ports SSH's settings name, one a line.
settings_ports() { bounded /usr/sbin/sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' | sort -un; }
# The addresses and ports SSH's settings ask to listen on, and those its socket unit listens on, as
# ADDRESS:PORT on one line. A socket on [::] that does not bind IPv6 alone takes IPv4 too.
settings_listen() { bounded /usr/sbin/sshd -T 2>/dev/null | awk '$1 == "listenaddress" { print $2 }' | LC_ALL=C sort -u | paste -sd' '; }
socket_listen() {
  local listen dual=yes
  listen=$(systemctl show -p Listen --value ssh.socket | sed -n 's/ (Stream)$//p') || return 1
  [ "$(systemctl show -p BindIPv6Only --value ssh.socket)" != ipv6-only ] || dual=''
  {
    echo "$listen"
    if [ -n "$dual" ]; then sed -n 's/^\[::\]:/0.0.0.0:/p' <<<"$listen"; fi
  } | sed '/^$/d' | LC_ALL=C sort -u | paste -sd' '
}

# Fails, saying why, when ssh.socket runs and listens on other addresses or ports than SSH's
# settings ask for: a reload would not move it, and a revert could not tell which is meant.
socket_listens_as_set() {
  local want have
  unit_active ssh.socket || return 0
  want=$(settings_listen) || want=''
  have=$(socket_listen) || have=''
  [ "$want" != "$have" ] || return 0
  echo "ssh.socket listens on ${have:-nothing}, but SSH's settings ask for ${want:-nothing}"
  return 1
}

# How SSH is started: by its socket, or as a service listening itself.
ssh_mode() { if unit_active ssh.socket; then echo socket; else echo service; fi; }

# Whether a name matches one of sshd's patterns in a list. A pattern's host part is not weighed, so
# a pattern for root at some host counts as root's; a negated one counts as none.
matches_any() {
  local name=$1 pattern patterns=()
  read -r -a patterns <<<"${2//,/ }"
  for pattern in "${patterns[@]}"; do
    [[ $pattern != '!'* ]] || continue
    pattern=${pattern%%@*}
    # shellcheck disable=SC2053 # a pattern, matched as sshd matches it
    if [[ $name == $pattern ]]; then return 0; fi
  done
  return 1
}

# Whether settings that `sshd -T` printed for root's login let root log in by a key: the login is
# allowed, and root has a key to log in by. Prints why not, and fails, otherwise. A key's own
# options are not read; the controller's fresh login checks the rest.
root_admitted() {
  local key value permit='' pubkey='' allow_users='' deny_users='' allow_groups='' deny_groups=''
  local key_files='' key_command=''
  while read -r key value; do
    case $key in
      permitrootlogin) permit=$value ;;
      pubkeyauthentication) pubkey=$value ;;
      allowusers) allow_users+=" $value" ;;
      denyusers) deny_users+=" $value" ;;
      allowgroups) allow_groups+=" $value" ;;
      denygroups) deny_groups+=" $value" ;;
      authorizedkeysfile) key_files=$value ;;
      authorizedkeyscommand) key_command=$value ;;
    esac
  done <<<"$1"
  case $permit in
    yes | prohibit-password | without-password) ;;
    *)
      echo "they give root permitrootlogin ${permit:-(unset)}"
      return 1
      ;;
  esac
  if [ "$pubkey" != yes ]; then
    echo "they give root pubkeyauthentication ${pubkey:-(unset)}"
    return 1
  fi
  if matches_any root "$deny_users"; then
    echo "their DenyUsers names root"
    return 1
  fi
  if [ -n "${allow_users// /}" ] && ! matches_any root "$allow_users"; then
    echo "their AllowUsers leaves root out"
    return 1
  fi
  local group groups=() allowed=''
  read -r -a groups <<<"$(id -Gn root)"
  for group in "${groups[@]}"; do
    if matches_any "$group" "$deny_groups"; then
      echo "their DenyGroups names root's group $group"
      return 1
    fi
    if matches_any "$group" "$allow_groups"; then allowed=yes; fi
  done
  if [ -n "${allow_groups// /}" ] && [ -z "$allowed" ]; then
    echo "their AllowGroups leaves root's groups out"
    return 1
  fi
  if [ -n "$key_command" ] && [ "$key_command" != none ]; then return 0; fi
  local path paths=()
  read -r -a paths <<<"$key_files"
  for path in "${paths[@]}"; do
    path=${path//%h//root}
    path=${path//%u/root}
    path=${path//%%/%}
    [[ $path == /* ]] || path=/root/$path
    if [ -f "$path" ] && ssh-keygen -l -f "$path" >/dev/null 2>&1; then return 0; fi
  done
  echo "root has no key that ssh-keygen reads in ${key_files:-any authorized keys file}"
  return 1
}

# Whether the settings files on disk let root log in by a key over the connection given (as
# `sshd -C` takes it, without the user). Prints why not.
live_root_admitted() {
  local settings
  settings=$(bounded /usr/sbin/sshd -T -f /etc/ssh/sshd_config -C "user=root,$1" 2>&1) || {
    echo "sshd cannot read them ($(tail -n 1 <<<"$settings"))"
    return 1
  }
  root_admitted "$settings"
}

# Whether SSH runs as the mode says, a listener is bound on every port its settings name and, with
# a connection given, its settings let root log in by a key over it. Says why not on stderr.
ssh_up() {
  local mode=$1 connection=${2:-} ports port why
  if [ "$mode" = socket ]; then unit_active ssh.socket || why='ssh.socket is not running'; else unit_active ssh.service || why='ssh.service is not running'; fi
  if [ -z "${why:-}" ]; then
    ports=$(settings_ports) && [ -n "$ports" ] || why="sshd names no port it listens on"
  fi
  if [ -z "${why:-}" ]; then
    for port in $ports; do
      [ -n "$(ss -Htln "sport = :$port")" ] || why="nothing listens on port $port"
    done
  fi
  if [ -z "${why:-}" ] && [ "$mode" = socket ]; then why=$(socket_listens_as_set) || true; fi
  if [ -z "${why:-}" ] && [ -n "$connection" ] && ! why=$(live_root_admitted "$connection"); then
    why="root could not log in: SSH's settings $why"
  fi
  if [ -n "${why:-}" ]; then
    echo "puni-guard: SSH is not up: $why" >&2
    return 1
  fi
}

# Binds SSH afresh in the mode given, from the settings on disk, and checks it is up. A socket
# whose server runs is not bound again, so the server stops first; sessions stay, as each runs on
# its own. systemd's count of the server's recent starts is cleared first: past its limit (5 in 10
# seconds by default) the server is not started, and the socket stops listening.
rebind_units() {
  bounded systemctl reset-failed ssh.service ssh.socket 2>/dev/null || true
  if [ "$1" = socket ]; then
    bounded systemctl stop ssh.service || return 1
    bounded systemctl restart ssh.socket || return 1
    bounded systemctl start ssh.service || return 1
  else
    bounded systemctl restart ssh.service || return 1
  fi
}
rebind_ssh() {
  local mode=$1 connection=${2:-}
  bounded systemctl daemon-reload || return 1
  ssh_read_settings rebind_units "$mode" || return 1
  ssh_up "$mode" "$connection"
}

# A server that does not run reads its settings when it starts.
reload_running_ssh() { if unit_active ssh.service; then bounded systemctl reload ssh.service; else true; fi; }

# Applies SSH's changed settings: bound again when the listeners moved, reloaded otherwise.
apply_ssh() {
  local before=$1 mode=$2 connection=$3
  bounded systemctl daemon-reload || return 1
  if [ "$before" != "$(ssh_listeners)" ]; then
    rebind_ssh "$mode" "$connection"
    return
  fi
  ssh_read_settings reload_running_ssh || return 1
  ssh_up "$mode" "$connection"
}

# SSH reads its settings when sshd starts or reloads, not at each login (but the authorized keys,
# read at each login), so a settings file written without a reload (by another hand, or by a play
# whose reload never ran) is on disk but not live, and `sshd -T` reads the disk. They are live when
# none of them changed since sshd last read them: since it started, or since guard last had it
# reload them (guard records when), whichever is later; a reload by another hand is not seen, so
# what it read counts as not live until sshd starts again. When sshd does not run they are live,
# as it reads them when it starts. A socket unit must also listen on the addresses and ports they
# ask for. Prints why they are not live, and fails, otherwise.
ssh_settings_live() {
  local why since recorded _digest newer
  why=$(ssh_settings_contained) || {
    echo "$why"
    return 1
  }
  why=$(socket_listens_as_set) || {
    echo "$why"
    return 1
  }
  unit_active ssh.service || return 0
  since=$(sshd_started) || {
    echo "when sshd started cannot be read"
    return 1
  }
  if [ -s "$ssh_record" ] && read -r _digest recorded <"$ssh_record" && [ -n "${recorded:-}" ] &&
    awk -v recorded="$recorded" -v since="$since" 'BEGIN { exit !(recorded > since) }'; then
    since=$recorded
  fi
  newer=$(ssh_settings_newer "$since") || {
    echo "SSH's settings files cannot be read"
    return 1
  }
  [ -n "$newer" ] || return 0
  echo "SSH's settings changed after sshd last read them ($(date -u -d "@$since" +%Y-%m-%dT%H:%M:%SZ)): $newer"
  return 1
}

# Prints what `sshd -T -C CONNECTION` says for the settings in DIR (laid out as /etc/ssh is), with
# the files staged in STAGE, when one is given, in their place (and those staged absent gone). It
# reads a private copy of the server's settings (ssh_settings_entries; the host keys are read where
# they are): each link in it is pointed into the copy, and one that leads outside
# /etc/ssh is refused, so nothing done to the copy reaches a live file. sshd reads Include paths
# as written, and a relative one under /etc/ssh, so each is pointed into the copy too.
settings_of() (
  dir=$1 stage=$2 connection=$3
  tree=$(mktemp -d "$state/sshd-settings.XXXXXX") || exit 1
  trap 'rm -rf "$tree"' EXIT
  while IFS= read -r path; do
    if [ -d "$dir/$path" ] && [ ! -L "$dir/$path" ]; then
      mkdir -p "$tree/$path" || exit 1
    else
      mkdir -p "$(dirname "$tree/$path")" && cp -a -- "$dir/$path" "$tree/$path" || exit 1
    fi
  done < <(ssh_settings_entries "$dir")
  while IFS= read -r -d '' link; do
    target=$(readlink -- "$link")
    [[ $target == /* ]] || continue
    [[ $target == /etc/ssh/* ]] || die "/etc/ssh/${link#"$tree"/} links to $target, outside /etc/ssh, so SSH's settings cannot be read apart from the live ones"
    ln -sfnT -- "$tree/${target#/etc/ssh/}" "$link" || exit 1
  done < <(find "$tree" -type l -print0)
  while IFS= read -r -d '' link; do
    [[ $(realpath -m -- "$link") == "$tree"/* ]] || die "/etc/ssh/${link#"$tree"/} leads outside /etc/ssh, so SSH's settings cannot be read apart from the live ones"
  done < <(find "$tree" -type l -print0)
  if [ -n "$stage" ]; then
    while read -r path kind; do
      [[ $path == /etc/ssh/* ]] || continue
      if [ "$kind" = absent ]; then
        rm -f "$tree/${path#/etc/ssh/}" || exit 1
      else
        # As a change installs it: renamed over the entry, so a link there is replaced, not
        # written through.
        mkdir -p "$(dirname "$tree/${path#/etc/ssh/}")" && replace_entry "$stage$path" "$tree/${path#/etc/ssh/}" || exit 1
      fi
    done < <(staged_entries "$stage")
  fi
  server_files=("$tree/sshd_config")
  [ ! -d "$tree/sshd_config.d" ] || server_files+=("$tree/sshd_config.d")
  find -L "${server_files[@]}" -maxdepth 1 -type f -exec \
    sed -i --follow-symlinks -E "s#^([[:space:]]*Include[[:space:]]+)/etc/ssh/#\\1$tree/#I; s#^([[:space:]]*Include[[:space:]]+)([^/[:space:]])#\\1$tree/\\2#I" {} +
  if grep -rqiE '^[[:space:]]*Include[[:space:]]+(.*[[:space:]])?/etc/ssh/' "${server_files[@]}"; then
    die "an Include under /etc/ssh names more than one path, so the staged settings cannot be read in place of the live ones"
  fi
  bounded /usr/sbin/sshd -T -f "$tree/sshd_config" -C "$connection"
)

# A revert comes back to SSH's settings as they are before the change, which are the ones SSH runs
# with (a change is not made otherwise), and must find root's login over CONNECTION working then.
# Fails, saying why, when those settings would not let root log in.
ssh_return_admitted() {
  local why
  bounded /usr/sbin/sshd -t >/dev/null 2>&1 || {
    echo "SSH's settings files now do not load"
    return 1
  }
  why=$(live_root_admitted "$1") && return 0
  echo "SSH's settings files now would not let root log in if the change were reverted ($why)"
  return 1
}

# ---- the firewall ----------------------------------------------------------------------------

# The tables a change owns besides puni's, as "FAMILY NAME", and the sets of its tables that
# traffic fills, as "FAMILY TABLE SET": the change's own (--table, --dynamic-set), or what a saved
# change recorded.
own_tables=()
dynamic_sets=()

# The loaded tables of puni's (named puni*) and, with `owned`, the change's own, as "family name"
# lines; fails when nft cannot list them.
tables_of() {
  local which=$1 tables own=''
  tables=$(bounded nft list tables) || return 1
  [ "$which" != owned ] || own=$(printf '%s\n' "${own_tables[@]}")
  awk -v own="$own" '
    BEGIN { n = split(own, list, "\n"); for (i = 1; i <= n; i++) if (list[i] != "") owned[list[i]] = 1 }
    $1 == "table" && ($3 ~ /^puni/ || (($2 " " $3) in owned)) { print $2, $3 }' <<<"$tables"
}

# A table as nft lists it, without what traffic put in the sets it fills by name (a meter's
# sources, and the count nft notes beside such a set's size), which change while the rules do not.
# Every other set and map keeps its members, and every rule its expressions.
without_traffic() {
  local family=$1 name=$2 entry set_family set_table set_name sets=''
  for entry in "${dynamic_sets[@]}"; do
    read -r set_family set_table set_name <<<"$entry"
    if [ "$set_family $set_table" = "$family $name" ]; then sets+=" $set_name"; fi
  done
  awk -v sets="$sets" '
    BEGIN { n = split(sets, list, " "); for (i = 1; i <= n; i++) filled[list[i]] = 1 }
    /^\t[a-z]+ [^ ]+ \{$/ || /^}$/ { inset = ($1 == "set" && ($2 in filled)) }
    inset && /^[[:space:]]*elements = \{/ { skip = 1 }
    skip { if (/\}/) skip = 0; next }
    inset { sub(/[[:space:]]*# count [0-9]+$/, "") }
    { print }'
}

# A dump is whole when it opens its table and closes it.
whole_table() { [ "$(head -n 1 "$1")" = "table $2 $3 {" ] && [ "$(tail -n 1 "$1")" = "}" ]; }

# Saves each loaded table of puni's and the change's own as DIR/FAMILY NAME, without counters and
# without what traffic put in the sets it fills, and checks that each is whole; fails when a
# listing, a dump or a write does.
save_firewall() {
  local dir=$1 tables family name
  mkdir -p "$dir" || return 1
  tables=$(tables_of owned) || return 1
  while read -r family name; do
    [ -n "$name" ] || continue
    bounded nft -s list table "$family" "$name" | without_traffic "$family" "$name" >"$dir/$family $name" || return 1
    whole_table "$dir/$family $name" "$family" "$name" || return 1
  done <<<"$tables"
}

# Takes the ownership a saved change recorded. A change saved before guard recorded it (as PR
# 242's guard saved them) owned puni's tables alone, saved whole; the sets in them that traffic
# fills are those that let it (flags dynamic).
load_ownership() {
  local kind rest
  own_tables=()
  dynamic_sets=()
  if [ ! -f "$1/firewall-owner" ]; then
    while IFS= read -r rest; do dynamic_sets+=("$rest"); done < <(
      awk 'FNR == 1 { family = $2; table = $3 } /^\tset [^ ]+ \{$/ { set = $2 } /^\t\tflags .*dynamic/ { print family, table, set }' \
        "$1"/firewall/* 2>/dev/null || true
    )
    return 0
  fi
  while read -r kind rest; do
    case $kind in
      table) own_tables+=("$rest") ;;
      set) dynamic_sets+=("$rest") ;;
    esac
  done <"$1/firewall-owner"
}

# Replaces every loaded table of a kind (puni's, or every one the change owns) with the given
# ruleset text in one transaction: no moment passes without the rest, and other programs' tables
# (k3s's, say) are kept.
replace_tables() {
  local which=$1 script tables status=0
  tables=$(tables_of "$which") || return 1
  script=$(mktemp) || return 1
  awk 'NF == 2 { print "destroy table", $1, $2 }' <<<"$tables" >"$script"
  cat >>"$script"
  bounded nft -f "$script" || status=$?
  rm -f "$script"
  return "$status"
}

# Whether the tables saved in SAVED are those in NOW, table by table, each without what traffic
# put in the sets it fills (a snapshot PR 242's guard saved holds that too).
same_tables() {
  local saved=$1 now=$2 path name
  [ "$(ls "$saved")" = "$(ls "$now")" ] || return 1
  for path in "$saved"/*; do
    [ -e "$path" ] || continue
    name=${path##*/}
    without_traffic "${name% *}" "${name#* }" <"$path" | cmp -s - "$now/$name" || return 1
  done
}

# Makes the tables saved in DIR the loaded ones the change owns, and checks that they are, table
# by table.
load_saved_firewall() {
  local dir=$1 now table
  [ -d "$dir" ] || return 1
  for table in "$dir"/*; do
    if [ -e "$table" ]; then cat "$table" || return 1; fi
  done | replace_tables owned || return 1
  now=$(mktemp -d) || return 1
  if save_firewall "$now" && same_tables "$dir" "$now"; then
    rm -rf "$now"
    return 0
  fi
  rm -rf "$now"
  return 1
}

# Loads the firewall files and has the firewall run, from now and from boot. Only puni's tables
# are replaced; a file that deletes another table a change owns (the bastion's, inet filter) does
# so in the same transaction that loads what replaces it.
load_firewall() {
  echo 'include "/etc/nftables.conf"' | replace_tables puni || return 1
  unit_active nftables.service || bounded systemctl start nftables.service || return 1
  unit_enabled nftables.service || bounded systemctl enable --quiet nftables.service || return 1
}

# ---- services ----------------------------------------------------------------------------------

# Enables or disables a service, and checks that it is. A unit systemd does not know is disabled.
set_enabled() {
  local unit=$1 want=$2
  if [ "$want" = enabled ]; then
    unit_enabled "$unit" || bounded systemctl enable --quiet --no-reload "$unit" || return 1
    unit_enabled "$unit"
  else
    if unit_enabled "$unit"; then bounded systemctl disable --quiet --no-reload "$unit" || return 1; fi
    ! unit_enabled "$unit"
  fi
}

# Stops a service and checks it stopped; a WireGuard tunnel's interface must be gone too.
stop_unit() {
  local unit=$1
  # systemd refuses to stop a unit it has no file for and that does not run, as a held service the
  # play never wrote; one whose file went while it ran it stops. So a refused stop is enough only
  # when the service is inactive.
  if ! bounded systemctl stop "$unit"; then
    [ "$(systemctl show --property=ActiveState --value -- "$unit")" = inactive ] || return 1
  fi
  ! unit_running "$unit" || return 1
  if [[ $unit =~ ^wg-quick@(.+)\.service$ ]]; then
    ! ip link show "${BASH_REMATCH[1]}" >/dev/null 2>&1 || return 1
  fi
}

# ---- files -------------------------------------------------------------------------------------

# Makes the missing directories above a path as the staged tree has them.
make_parents() {
  local stage=$1 path=$2 dir
  dir=$(dirname "$path")
  [ -d "$dir" ] && return 0
  make_parents "$stage" "$dir" || return 1
  if [ -d "$stage$dir" ]; then
    install -d -m "$(stat -c %a "$stage$dir")" -o "$(stat -c %u "$stage$dir")" \
      -g "$(stat -c %g "$stage$dir")" "$dir"
  else
    mkdir "$dir"
  fi
}

# Puts a copy of `from` at `path` by renaming over the directory entry, so a link at `path` is
# replaced, not written through.
replace_entry() {
  local from=$1 path=$2
  rm -rf "$path.puni-guard" && cp -a "$from" "$path.puni-guard" && mv -T "$path.puni-guard" "$path"
}

# ---- a change's saved state --------------------------------------------------------------------

# Saves, for each staged path, the live entry or that it was absent; the firewall's loaded tables;
# which tables the change owns; whether the firewall ran and was enabled; each declared service's
# state, a held one (given as held:NAME) marked "held"; SSH's listeners and how SSH is started; and
# the connection root's login is checked over. Fails, saving nothing, when any of it cannot be
# read.
save_state() {
  local stage=$1 save=$2 connection=$3
  shift 3
  rm -rf "$save.new"
  mkdir -p "$save.new/files" || return 1
  : >"$save.new/absent"
  local path _kind
  while read -r path _kind; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      mkdir -p "$save.new/files$(dirname "$path")" && cp -a "$path" "$save.new/files$path" || return 1
    else
      echo "$path" >>"$save.new/absent"
    fi
  done < <(staged_entries "$stage")
  save_firewall "$save.new/firewall" || return 1
  {
    if [ "${#own_tables[@]}" -gt 0 ]; then printf 'table %s\n' "${own_tables[@]}"; fi
    if [ "${#dynamic_sets[@]}" -gt 0 ]; then printf 'set %s\n' "${dynamic_sets[@]}"; fi
  } >"$save.new/firewall-owner" || return 1
  echo "$connection" >"$save.new/connection" || return 1
  local unit held
  for unit in nftables.service "$@"; do
    held=''
    if [[ $unit == held:* ]]; then
      unit=${unit#held:}
      held=' held'
    fi
    echo "$unit $(unit_running "$unit" && echo active || echo inactive) $(unit_enabled "$unit" && echo enabled || echo disabled)$held"
  done >"$save.new/units"
  ssh_listeners >"$save.new/listeners"
  ssh_mode >"$save.new/ssh-mode"
  bounded sync -f "$save.new" || return 1
  rm -rf "$save"
  mv -T "$save.new" "$save"
}

# ---- reverting ---------------------------------------------------------------------------------

revert_failures=()
step() {
  local what=$1
  shift
  if ! "$@"; then revert_failures+=("$what"); fi
}

# Puts back each saved entry that differs from the live one, and removes each path that was absent.
# One that is as saved is left alone: rewriting SSH's settings files unchanged would mark them
# changed since sshd read them, and no change would be taken after.
restore_files() {
  local save=$1 path failed=0
  while IFS= read -r path; do
    if [ ! -L "$save/files$path" ] && ! entry_pending "$save/files" "$path" file; then continue; fi
    if [ -e "$save/files$path" ] || [ -L "$save/files$path" ]; then
      make_parents "$save/files" "$path" && replace_entry "$save/files$path" "$path" || failed=1
    fi
  done < <(cd "$save/files" && find . \( -type f -o -type l \) -printf '/%P\n')
  while IFS= read -r path; do
    [ -z "$path" ] || rm -f "$path" || failed=1
  done <"$save/absent"
  bounded sync || failed=1
  return "$failed"
}

# Keeps a service from starting until the next change; with `/run`, only until the next boot.
hold_off() {
  local base=${2:-/etc}
  mkdir -p "$base/systemd/system/$1.d" &&
    printf '[Unit]\nConditionPathExists=/run/puni-guard-never\n' >"$base/systemd/system/$1.d/$held_drop_in"
}

# Stops each service that was not running before the change, while the change's files are still
# there (a tunnel is taken down by its own configuration), and disables it if it was disabled. A
# held one is held off first: the play that starts it may still run, and must not start it again
# behind the firewall put back.
stop_started_units() {
  local save=$1 unit was enabled held failed=0
  while read -r unit was enabled held; do
    [ "$was" = inactive ] && [ -n "$held" ] || continue
    hold_off "$unit" || failed=1
  done <"$save/units"
  bounded systemctl daemon-reload || failed=1
  while read -r unit was enabled held; do
    [ "$unit" != nftables.service ] && [ "$was" = inactive ] || continue
    stop_unit "$unit" || failed=1
    set_enabled "$unit" "$enabled" || failed=1
  done <"$save/units"
  return "$failed"
}

# Runs each service that ran before the change again, from the restored files, as it was enabled.
# A held service that ran before is left as it is.
restart_running_units() {
  local save=$1 unit was enabled held failed=0
  while read -r unit was enabled held; do
    [ "$unit" != nftables.service ] && [ "$was" = active ] && [ -z "$held" ] || continue
    bounded systemctl restart "$unit" || failed=1
    unit_active "$unit" || failed=1
    set_enabled "$unit" "$enabled" || failed=1
  done <"$save/units"
  return "$failed"
}

# At boot this boot's start jobs are already queued: a service that was not enabled before the
# change is held off for this boot and disabled; one that was is enabled.
hold_boot_units() {
  local save=$1 unit was enabled held failed=0
  while read -r unit was enabled held; do
    if [ "$enabled" = disabled ]; then hold_off "$unit" /run || failed=1; fi
    set_enabled "$unit" "$enabled" || failed=1
  done <"$save/units"
  return "$failed"
}

# A service enabled before the change, which the change disabled, starts once the boot allows.
start_boot_units() {
  local save=$1 unit was enabled held failed=0
  while read -r unit was enabled held; do
    [ "$unit" != nftables.service ] && [ "$enabled" = enabled ] || continue
    bounded systemctl start --no-block "$unit" || failed=1
  done <"$save/units"
  return "$failed"
}

restore_firewall_unit() {
  local save=$1 unit was enabled _
  read -r unit was enabled _ < <(grep '^nftables.service ' "$save/units") || return 1
  # Stopping the firewall flushes no tables (guard's drop-in), so the restored ones stay.
  if [ "$was" = inactive ] && unit_active "$unit"; then bounded systemctl stop "$unit" || return 1; fi
  set_enabled "$unit" "$enabled" && bounded systemctl daemon-reload
}

# SSH is put back only when the change applied SSH's settings: then it is bound afresh in the way
# it was started before, from the restored settings, every time a revert runs, and must let root
# log in again over the connection the change was checked over.
restore_ssh() {
  local save=$1
  [ -e "$save/ssh-applied" ] || return 0
  rebind_ssh "$(cat "$save/ssh-mode")" "$(cat "$save/connection" 2>/dev/null || true)"
}

# At boot SSH has not started yet: it reads the restored settings when it does.
record_boot_ssh() {
  local digest
  [ -e "$1/ssh-applied" ] || return 0
  digest=$(ssh_settings_digest) && ssh_record_now "$digest"
}

# Puts back what the change with this id saved; every step runs even when an earlier one failed,
# and it fails when any did.
restore_all() {
  local id=$1 boot=$2 save=$saves/$1
  revert_failures=()
  [ -d "$save" ] || {
    revert_failures+=("the saved state of $id is missing")
    return 1
  }
  load_ownership "$save"
  if [ "$boot" = boot ]; then
    # The firewall loaded the change's files before this ran (puni-guard-boot.service runs after
    # it); nothing that listens has started. The saved tables are loaded and checked, and systemd
    # reads the units again, so SSH's socket is generated from the restored sshd_config.
    step 'restore the files' restore_files "$save"
    step 'note the settings SSH starts with' record_boot_ssh "$save"
    step 'put back which services start' hold_boot_units "$save"
    step 'have systemd read the restored units and SSH settings' bounded systemctl daemon-reload
    step 'load the saved firewall tables' load_saved_firewall "$save/firewall"
    step 'put the firewall service back' restore_firewall_unit "$save"
    step 'start the services that were enabled' start_boot_units "$save"
  else
    step 'stop the services the change started' stop_started_units "$save"
    step 'restore the files' restore_files "$save"
    step 'load the saved firewall tables' load_saved_firewall "$save/firewall"
    step 'put the firewall service back' restore_firewall_unit "$save"
    step 'apply the restored SSH settings' restore_ssh "$save"
    step 'run the services as they were' restart_running_units "$save"
    # A service started again may load a table of its own; the saved ones are what stays.
    step 'load the saved firewall tables again' load_saved_firewall "$save/firewall"
  fi
  [ "${#revert_failures[@]}" -eq 0 ]
}

disarm() {
  local id=$1
  bounded systemctl stop "$timer_prefix-$id.timer" 2>/dev/null || true
  bounded systemctl disable --quiet --no-reload "$boot_unit" || return 1
}

# Reverts the change with this id. Only once every step worked is the outcome written and then
# the marker removed; otherwise the marker stays for the next try.
revert_change() {
  local id=$1 boot=$2
  set_phase reverting "$id" || return 1
  pause_at reverting
  if ! restore_all "$id" "$boot"; then
    local failures
    failures=$(printf '%s; ' "${revert_failures[@]}")
    note "revert of $id incomplete, tried again while the marker stays: ${failures%; }"
    echo "the revert of $id is incomplete (${failures%; }); it is tried again" >&2
    return 1
  fi
  echo reverted | write_synced "$outcomes/$id" || return 1
  pause_at unmarking
  rm -f "$marker" "$phase_file" || return 1
  bounded sync "$state" || return 1
  pause_at unmarked
  disarm "$id" || note "the boot unit stayed enabled after reverting $id; it disables itself at boot"
  rm -f "$expiring/$id"
  note "reverted $id"
}

# ---- commands ----------------------------------------------------------------------------------

cmd_change() {
  [ $# -ge 2 ] || die 'change needs an id and a timeout in seconds'
  local id=$1 timeout=$2
  shift 2
  valid_id "$id"
  [[ $timeout =~ ^[0-9]+$ ]] && [ "$timeout" -ge 5 ] || die "the timeout '$timeout' is not a whole number of seconds, 5 or more"
  local paths=() units=() held=() reload='' connection='' arg
  for arg in "$@"; do
    case $arg in
      --path=*)
        [[ ${arg#--path=} =~ ^(jump\ [^[:space:]]+:[0-9]+|login\ [a-z_][a-z0-9_-]*)$ ]] || die "the path '${arg#--path=}' is neither 'jump HOST:PORT' nor 'login USER'"
        paths+=("${arg#--path=}")
        ;;
      --unit=*)
        [[ ${arg#--unit=} =~ ^[A-Za-z0-9@._-]+\.service\ (started|stopped)\ (enabled|disabled)(\ /[^[:space:]]+)*$ ]] || die "the unit '${arg#--unit=}' is not 'NAME.service started|stopped enabled|disabled [FILE...]'"
        units+=("${arg#--unit=}")
        ;;
      --hold=*)
        [[ ${arg#--hold=} =~ ^[A-Za-z0-9@._-]+\.service$ ]] || die "the held unit '${arg#--hold=}' is not 'NAME.service'"
        held+=("held:${arg#--hold=}")
        ;;
      --reload) reload=yes ;;
      --connection=*)
        [[ ${arg#--connection=} =~ ^host=[^,[:space:]]+,addr=[^,[:space:]]+,laddr=[^,[:space:]]+,lport=[0-9]+$ ]] || die "the connection '${arg#--connection=}' is not 'host=H,addr=A,laddr=L,lport=P'"
        connection=${arg#--connection=}
        ;;
      --table=*)
        [[ ${arg#--table=} =~ ^(inet|ip|ip6|arp|bridge|netdev)\ [A-Za-z0-9_-]+$ ]] || die "the table '${arg#--table=}' is not 'FAMILY NAME'"
        own_tables+=("${arg#--table=}")
        ;;
      --dynamic-set=*)
        [[ ${arg#--dynamic-set=} =~ ^(inet|ip|ip6|arp|bridge|netdev)\ [A-Za-z0-9_-]+\ [A-Za-z0-9_]+$ ]] || die "the set '${arg#--dynamic-set=}' is not 'FAMILY TABLE SET'"
        dynamic_sets+=("${arg#--dynamic-set=}")
        ;;
      *) die "unknown argument '$arg'" ;;
    esac
  done
  # The connection this command came over, when none was given: root's, as the controller runs it.
  if [ -z "$connection" ] && [ -n "${SSH_CONNECTION:-}" ]; then
    local client _client_port server server_port
    read -r client _client_port server server_port <<<"$SSH_CONNECTION"
    connection="host=$client,addr=$client,laddr=$server,lport=$server_port"
  fi
  local stage=$stages/$id save=$saves/$id
  # The operation runs to its end even if the controller that started it is gone; the timer
  # undoes it then.
  trap '' HUP PIPE
  take_lock 60
  local waiting=''
  if [ -e "$marker" ]; then
    waiting=$(marked_id)
    [ "$waiting" = "$id" ] || die "the change $waiting is waiting to be confirmed or reverted; no other change is made, or taken as unchanged, until it is"
    [ "$(phase_of)" = "applied $id" ] || die "the change $id is $(phase_of | cut -d' ' -f1), not applied; it is reverted, by its timer or at once by confirm"
  fi
  case $(outcome_of "$id") in
    '' | unchanged) ;;
    *) die "the change id $id was used already ($(outcome_of "$id")); each change has its own" ;;
  esac
  [ -d "$stage" ] || die "nothing is staged for $id in $stage"
  # A revert comes back to SSH's settings files as they are, so SSH must run with them; checked
  # before anything changes, a held service's hold too.
  local unloaded
  if ! unloaded=$(ssh_settings_live); then
    die "SSH does not run with its settings files as they are: $unloaded; nothing was changed. Put them back as sshd read them, or, if it should run with them, restart ssh.service and run the change again"
  fi
  # What earlier changes staged and saved goes after a month; their outcomes stay.
  find "$stages" "$saves" -mindepth 1 -maxdepth 1 -mtime +30 -exec rm -rf {} + 2>/dev/null || true
  # Holds a revert left on a service, which this change no longer needs.
  if compgen -G "/run/systemd/system/*.d/$held_drop_in" >/dev/null ||
    compgen -G "/etc/systemd/system/*.d/$held_drop_in" >/dev/null; then
    rm -f /run/systemd/system/*.d/"$held_drop_in" /etc/systemd/system/*.d/"$held_drop_in"
    bounded systemctl daemon-reload
  fi

  local entries=() path kind ssh_changed=''
  while read -r path kind; do
    if entry_pending "$stage" "$path" "$kind"; then
      entries+=("$path${kind:+ $kind}")
      [[ $path != /etc/ssh/* ]] || ssh_changed=yes
    fi
  done < <(staged_entries "$stage")
  local reasons=()
  for path in "${entries[@]}"; do reasons+=("${path% absent}"); done
  unit_active nftables.service || reasons+=('the firewall is not running')
  unit_enabled nftables.service || reasons+=('the firewall is not enabled')
  [ -z "$reload" ] || reasons+=('the loaded firewall differs from its files')
  local spec name want enable unit_files_line unit_files=() restart_units=() unit_names=()
  for spec in "${units[@]}"; do
    read -r name want enable unit_files_line <<<"$spec"
    unit_names+=("$name")
    read -r -a unit_files <<<"${unit_files_line:-}"
    local touched=''
    for path in "${unit_files[@]}"; do
      if printf '%s\n' "${entries[@]}" | sed 's/ absent$//' | grep -qxF -- "$path"; then touched=yes; fi
    done
    if [ "$want" = started ] && { [ -n "$touched" ] || ! unit_active "$name"; }; then
      restart_units+=("$name")
      reasons+=("$name starts")
    fi
    if [ "$want" = stopped ] && unit_active "$name"; then reasons+=("$name stops"); fi
    if [ "$enable" = enabled ] && ! unit_enabled "$name"; then reasons+=("$name is enabled"); fi
    if [ "$enable" = disabled ] && unit_enabled "$name"; then reasons+=("$name is disabled"); fi
  done
  record_staged "$stage"
  if [ "${#reasons[@]}" -eq 0 ]; then
    if [ -n "$waiting" ]; then
      echo "changed $id"
    else
      echo unchanged | write_synced "$outcomes/$id" || die "could not write the outcome of $id"
      echo unchanged
    fi
    return 0
  fi
  # A play changes once: a second change under the same id would save over the first one's state.
  [ -z "$waiting" ] || die "the change $id is waiting already, and more is staged under it: ${reasons[*]}; a play stages everything before its change"

  # The settings a revert comes back to must let root log in, before anything changes.
  local why
  if [ -n "$ssh_changed" ]; then
    [ -n "$connection" ] || die "the change $id changes SSH, but no connection is known to check root's login over (--connection, or SSH_CONNECTION); nothing was changed"
    why=$(ssh_return_admitted "$connection") || die "$why; the change $id was not made"
  fi

  # Saved before anything is armed or changed: a change whose state cannot be saved is not made.
  save_state "$stage" "$save" "$connection" "${unit_names[@]}" "${held[@]}" || die "could not save what the change $id would replace (its files, the loaded firewall tables or the services' state); nothing was changed"

  # Arm next, so whatever happens after this point is undone. The timer's service runs again
  # while its revert is incomplete. No change waits, so a timer left by one that died before its
  # marker has nothing to revert.
  bounded systemctl stop "$timer_prefix-*.timer" 2>/dev/null || true
  bounded systemd-run --quiet --collect --unit="$timer_prefix-$id" --on-active="${timeout}s" \
    --timer-property=AccuracySec=1s --property=Restart=on-failure --property=RestartSec=10 \
    --property=StartLimitIntervalSec=0 /usr/local/sbin/puni-guard revert "$id" || die "could not arm the revert timer of $id; nothing was changed"
  bounded systemctl enable --quiet --no-reload "$boot_unit" || die "could not enable the boot revert of $id; nothing was changed"
  note "armed $id"
  pause_at armed
  {
    echo "$id"
    for path in "${paths[@]}"; do echo "path $path"; done
  } | write_synced "$marker" || die "could not write the marker of $id; nothing was changed, and its timer finds nothing to revert"
  set_phase applying "$id" || die "could not write the phase of $id; its timer reverts it"
  note "marked $id"
  pause_at marked

  local listeners failed=''
  listeners=$(cat "$save/listeners")
  [ -z "$ssh_changed" ] || : >"$save/ssh-applied" || failed="saving that SSH changes failed"
  for path in "${entries[@]}"; do
    if [[ $path == *\ absent ]]; then
      rm -f "${path% absent}" || failed="removing ${path% absent} failed"
    else
      make_parents "$stage" "$path" && replace_entry "$stage$path" "$path" || failed="installing $path failed"
    fi
  done
  bounded sync || failed=${failed:-syncing the installed files failed}
  pause_at installed
  if [ -z "$failed" ] && [ -n "$ssh_changed" ]; then
    bounded /usr/sbin/sshd -t || failed="the staged SSH settings do not load"
  fi
  if [ -z "$failed" ] && [ -n "$ssh_changed" ] && ! why=$(live_root_admitted "$connection"); then
    failed="the staged SSH settings would not let root log in ($why)"
  fi
  if [ -z "$failed" ]; then
    bounded nft -c -f /etc/nftables.conf || failed="the staged firewall does not load"
  fi
  # SSH first, under the firewall loaded before: a change whose SSH does not come up listening is
  # reverted before its firewall, which may admit less, is ever loaded.
  if [ -z "$failed" ] && [ -n "$ssh_changed" ]; then
    apply_ssh "$listeners" "$(cat "$save/ssh-mode")" "$connection" || failed="applying SSH's settings failed"
  fi
  pause_at ssh-applied
  [ -n "$failed" ] || load_firewall || failed="loading the firewall failed"
  if [ -z "$failed" ]; then
    for spec in "${units[@]}"; do
      read -r name want enable _ <<<"$spec"
      set_enabled "$name" "$enable" || failed="making $name $enable failed"
      if [ "$want" = stopped ]; then
        stop_unit "$name" || failed="stopping $name failed"
      elif printf '%s\n' "${restart_units[@]}" | grep -qxF -- "$name"; then
        bounded systemctl restart "$name" && unit_active "$name" || failed="starting $name failed"
      fi
    done
  fi
  if [ -z "$failed" ]; then
    set_phase applied "$id" || failed="writing that $id is applied failed"
  fi
  if [ -n "$failed" ]; then
    note "refused $id: $failed"
    if revert_change "$id" live; then die "$failed; what was there before is back"; fi
    die "$failed; its revert is incomplete, and its timer tries again"
  fi
  note "changed $id"
  echo "changed $id"
}

# Every path a play has staged, files and directories, so the next play's staging tree starts with
# their live copies.
record_staged() {
  local list=$state/staged-paths
  { cat "$list" 2>/dev/null || true; (cd "$1" && find . -mindepth 1 -printf '/%P\n'); } | sort -u | write_synced "$list" || die "could not record the staged paths"
}

# Starts a play's own staging tree with a copy of the live files and directories that plays
# staged before, with their owners and modes, so a role that stages what is already live changes
# nothing in it.
cmd_stage() {
  [ $# -eq 1 ] || die 'stage needs the id of the change'
  local id=$1 path
  valid_id "$id"
  local stage=$stages/$id
  [ ! -e "$stage" ] || die "$id is staged already; each play stages under an id of its own"
  rm -rf "$stage.new"
  mkdir -m 0700 "$stage.new"
  if [ -f "$state/staged-paths" ]; then
    while IFS= read -r path; do
      if [ -L "$path" ] || [ ! -e "$path" ]; then continue; fi
      if [ -d "$path" ]; then
        mkdir -p "$stage.new$path"
        chown --reference="$path" "$stage.new$path"
        chmod --reference="$path" "$stage.new$path"
      else
        cp -a --parents "$path" "$stage.new"
      fi
    done <"$state/staged-paths"
  fi
  mv -T "$stage.new" "$stage"
  echo "staged $id"
}

cmd_revert() {
  [ $# -eq 1 ] || die 'revert needs the id of the change it undoes, or --boot'
  local id=$1
  if [ "$id" != --boot ]; then
    valid_id "$id"
    # Said before waiting for the lock: once the timer ran out, the change is not kept.
    mkdir -p "$expiring"
    : >"$expiring/$id"
  fi
  take_lock 600
  if [ ! -e "$marker" ]; then
    # Nothing waits to be confirmed, so nothing has to run at boot either.
    bounded systemctl disable --quiet --no-reload "$boot_unit"
    rm -f "$expiring/$id"
    echo 'nothing to revert'
    return 0
  fi
  local marked
  marked=$(marked_id)
  if [ "$id" != --boot ] && [ "$id" != "$marked" ]; then
    rm -f "$expiring/$id"
    echo "the change waiting is $marked, not $id"
    return 0
  fi
  if ! revert_change "$marked" "$([ "$id" = --boot ] && echo boot || echo live)"; then
    echo "incomplete $marked"
    return 1
  fi
  echo "reverted $marked"
}

# The fingerprints of the keys in a user's authorized_keys, on one line.
key_fingerprints() {
  local home
  home=$(home_of "$1") && [ -n "$home" ] && [ -f "$home/.ssh/authorized_keys" ] || return 0
  ssh-keygen -l -f "$home/.ssh/authorized_keys" 2>/dev/null | awk '{ print $2 }' | tr '\n' ' '
}

cmd_confirm() {
  [ $# -eq 1 ] || die 'confirm needs the id of the change'
  local id=$1
  valid_id "$id"
  take_lock 120
  if [ ! -e "$marker" ]; then
    case $(outcome_of "$id") in
      unchanged) echo unchanged ;;
      kept) echo "confirmed $id" ;;
      reverted)
        echo "reverted $id"
        return 3
        ;;
      *)
        echo "unknown $id"
        return 6
        ;;
    esac
    return 0
  fi
  local marked
  marked=$(marked_id)
  if [ "$marked" != "$id" ]; then
    echo "waiting $marked"
    return 4
  fi
  if [ -e "$expiring/$id" ]; then
    echo "expired $id"
    return 3
  fi
  case $(phase_of) in
    "applied $id") ;;
    "applying $id")
      # Its operation holds the lock while it runs, so it died before the change was whole.
      echo "unfinished $id"
      note "confirm found $id unfinished, and reverts it"
      if revert_change "$id" live; then echo "reverted $id"; else echo "incomplete $id"; fi
      return 3
      ;;
    *)
      echo "reverting $id"
      return 3
      ;;
  esac
  echo "pending $id"
  local line path keys
  while IFS= read -r line; do
    path=${line#path }
    case $path in
      'login '*) keys=$(key_fingerprints "${path#login }") ;;
      'jump '*) keys=$(key_fingerprints jump) ;;
      *) keys='' ;;
    esac
    echo "path $path${keys:+ ${keys% }}"
  done < <(sed -n '2,$p' "$marker")
  echo ready
  local reply=''
  read -r -t 300 reply || true
  case $reply in
    "confirm $id")
      if [ -e "$expiring/$id" ]; then
        echo "expired $id"
        return 3
      fi
      echo kept | write_synced "$outcomes/$id" || die "could not write that $id is kept; its timer reverts it"
      rm -f "$marker" "$phase_file"
      bounded sync "$state"
      disarm "$id" || note "the boot unit stayed enabled after keeping $id; it disables itself at boot"
      note "confirmed $id"
      echo "confirmed $id"
      ;;
    "revert $id")
      if revert_change "$id" live; then
        echo "reverted $id"
      else
        echo "incomplete $id"
      fi
      return 3
      ;;
    *)
      note "left $id to its timer"
      echo "left $id to its timer"
      return 5
      ;;
  esac
}

cmd_status() {
  if [ -e "$marker" ]; then echo "waiting $(marked_id) ($(phase_of | cut -d' ' -f1))"; else echo idle; fi
}

# Reads SSH's effective settings for a connection from a copy of /etc/ssh with the files staged
# under ID in their place (and those staged absent gone), so a role can refuse settings before any
# of them is live.
cmd_sshd_settings() {
  [ $# -eq 2 ] || die 'sshd-settings needs the id of the change and a connection, as sshd -C takes it'
  local id=$1 connection=$2 stage=$stages/$1
  valid_id "$id"
  [ -d "$stage" ] || die "nothing is staged for $id in $stage"
  settings_of /etc/ssh "$stage" "$connection"
}

cmd_ssh_loaded() {
  local unloaded
  if ! unloaded=$(ssh_settings_live); then
    echo "not loaded: $unloaded"
    return 1
  fi
  echo loaded
}

[ "$(id -u)" -eq 0 ] || die 'runs as root only'
command=${1:-}
shift || true
# What only reads runs before guard's directories are made, so a preview that asks changes nothing.
case $command in
  status)
    cmd_status
    exit
    ;;
  ssh-loaded)
    cmd_ssh_loaded
    exit
    ;;
esac
mkdir -p "$state" "$stages" "$saves" "$outcomes" "$expiring"
case $command in
  stage) cmd_stage "$@" ;;
  change) cmd_change "$@" ;;
  confirm) cmd_confirm "$@" ;;
  revert) cmd_revert "$@" ;;
  sshd-settings) cmd_sshd_settings "$@" ;;
  *) die "unknown command '$command'; use stage, change, confirm, revert, status, sshd-settings or ssh-loaded" ;;
esac
