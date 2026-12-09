# @NAME@ is off (proxy plan decision 11): nothing passes. Its key is in no profile, so nothing
# logs in to it, and its endpoint still ends in an explicit refusal.
endpoint "ssh" "@NAME@" {
  hosts = ["@HOST@"]
  @TUNNEL@
}

credential "ssh_key" "@NAME@-root" {
  endpoint = ssh.@NAME@
}

rule "@NAME@-off" {
  endpoint  = ssh.@NAME@
  priority  = 100
  condition = "true"
  verdict   = "deny"
  reason    = "@NAME@ is off"
}
