# @NAME@ is read-only (proxy plan decision 11): only the listed reading commands pass.
endpoint "ssh" "@NAME@" {
  hosts = ["@HOST@"]
  @TUNNEL@
}

credential "ssh_key" "@NAME@-root" {
  endpoint = ssh.@NAME@
}

rule "@NAME@-reading" {
  endpoint  = ssh.@NAME@
  priority  = 100
  condition = "ssh.verb == 'exec' && ssh.command in @READING@"
  verdict   = "allow"
}

rule "@NAME@-rest" {
  endpoint  = ssh.@NAME@
  priority  = -100
  condition = "true"
  verdict   = "deny"
  reason    = "@NAME@ is read-only, and this is not a listed reading command"
}
