# The web (proxy plan decision 10): unlisted sites are inspected and pass, in every mode. The
# model gateway is agentgateway, behind Caddy at the proxy's own private address.
endpoint "https" "unknown" {
  hosts = []
}

rule "web-inspected" {
  endpoint  = https.unknown
  condition = "true"
  verdict   = "allow"
}

endpoint "https" "model-gateway" {
  hosts = ["@MODEL_GATEWAY@"]
}

# Injects nothing: agents send their own agentgateway key. In the agents' profile, it makes the
# model gateway's name dispatch to this endpoint.
credential "passthrough" "model-gateway" {
  endpoint = https.model-gateway
}

rule "model-gateway" {
  endpoint  = https.model-gateway
  condition = "true"
  verdict   = "allow"
}

# Waits on the dashboard for the owner, with no notifier, and is refused at its timeout. The
# built-in `dashboard` approver is not used: it never times out (decision 11).
approver "human_approver" "owner" {
  # No channel and no credential: nothing is notified, and the owner decides on the dashboard.
  channel = ""
  timeout = @ASK_TIMEOUT@
}
