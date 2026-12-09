# @NAME@ asks (proxy plan decision 11): listed reading commands pass; everything else waits for
# the owner's approval on the dashboard, and is refused when that times out.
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

rule "@NAME@-ask" {
  endpoint  = ssh.@NAME@
  priority  = -100
  condition = "true"
  approve   = [human_approver.owner]
}
