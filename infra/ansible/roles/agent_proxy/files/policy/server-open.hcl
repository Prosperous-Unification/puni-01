# @NAME@ is open (proxy plan decision 10): commands, shells without a terminal and file transfer
# pass; terminals and every kind of forwarding are refused, as their contents would not be
# logged. No rule reads ssh.stdin, which would refuse long or paused input.
endpoint "ssh" "@NAME@" {
  hosts = ["@HOST@"]
  @TUNNEL@
}

credential "ssh_key" "@NAME@-root" {
  endpoint = ssh.@NAME@
}

rule "@NAME@-no-terminal" {
  endpoint  = ssh.@NAME@
  priority  = 100
  condition = "ssh.verb == 'pty'"
  verdict   = "deny"
  reason    = "@NAME@ is open: terminals are refused, as their contents would not be logged"
}

rule "@NAME@-no-forward" {
  endpoint  = ssh.@NAME@
  priority  = 100
  condition = "ssh.verb == 'forward'"
  verdict   = "deny"
  reason    = "@NAME@ is open: forwarding is refused, as its contents would not be logged"
}

rule "@NAME@-commands" {
  endpoint  = ssh.@NAME@
  condition = "ssh.verb in ['exec', 'shell'] || (ssh.verb == 'subsystem' && ssh.subsystem == 'sftp')"
  verdict   = "allow"
}

# Clawpatrol allows what no rule matches, so the endpoint ends in an explicit refusal.
rule "@NAME@-rest" {
  endpoint  = ssh.@NAME@
  priority  = -100
  condition = "true"
  verdict   = "deny"
  reason    = "@NAME@ is open, and this is neither a command, a shell nor file transfer"
}
