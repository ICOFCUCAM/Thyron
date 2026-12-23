# Contabo credentials come from the release pipeline's environment
# (CNTB_OAUTH2_CLIENT_ID, CNTB_OAUTH2_CLIENT_SECRET, CNTB_OAUTH2_USER,
# CNTB_OAUTH2_PASS), one Contabo account per environment; never from a file.
provider "contabo" {}
