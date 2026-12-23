#!/usr/bin/env bash
set -euo pipefail

apt-get update
apt-get install -y ca-certificates curl git ufw

curl -fsSL https://get.docker.com | sh
usermod -aG docker ubuntu

ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

mkdir -p /opt/hitl-connect
