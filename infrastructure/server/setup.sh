#!/usr/bin/env bash
# Instala y publica XPLORA DARIÉN en un servidor Ubuntu (AWS EC2, Oracle Cloud u otro VPS).
#
# Uso como "user data" de EC2 (se ejecuta solo al crear la instancia, como root):
#   #!/bin/bash
#   curl -fsSL -o /root/setup.sh https://raw.githubusercontent.com/samaba-God-777/xplora-darien/main/infrastructure/server/setup.sh
#   bash /root/setup.sh
#
# Uso manual por SSH:  bash setup.sh [dominio]
# Sin dominio propio se usa <ip>.sslip.io, que apunta a la IP pública y admite HTTPS.
# Registro de la instalación: /var/log/xplora-setup.log
set -euo pipefail
exec > >(sudo tee -a /var/log/xplora-setup.log) 2>&1

export HOME="${HOME:-/root}"
REPO_URL="https://github.com/samaba-God-777/xplora-darien.git"
APP_DIR="/opt/xplora-darien"

echo "==> Paquetes del sistema y Docker"
if ! command -v docker >/dev/null; then
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl git openssl
  curl -fsSL https://get.docker.com | sudo sh
fi

echo "==> Memoria swap (la compilación de Rust y Next.js necesita más de 2 GB)"
if ! sudo swapon --show | grep -q /swapfile; then
  sudo fallocate -l 4G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

echo "==> Puertos 80 y 443 en el firewall de la máquina (necesario en Oracle; inofensivo en AWS)"
if sudo iptables -L INPUT -n 2>/dev/null | grep -q "REJECT"; then
  for port in 80 443; do
    sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null \
      || sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport "$port" -j ACCEPT
  done
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent || true
  sudo netfilter-persistent save || true
fi

echo "==> Código"
if [ -d "$APP_DIR/.git" ]; then
  sudo git -C "$APP_DIR" pull --ff-only
else
  sudo git clone "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

PUBLIC_IP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
DOMAIN="${1:-${PUBLIC_IP//./-}.sslip.io}"

if [ ! -f .env ]; then
  echo "==> Generando .env con secretos aleatorios"
  sudo tee .env >/dev/null <<EOF
DOMAIN=$DOMAIN
POSTGRES_USER=xplora
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
JWT_TTL_MINUTES=60
CORS_ORIGINS=https://$DOMAIN
NEXT_PUBLIC_API_URL=https://$DOMAIN/api/v1
NEXT_PUBLIC_SITE_URL=https://$DOMAIN
PUBLIC_FILES_URL=https://$DOMAIN/files
HIGGSFIELD_API_KEY_ID=
HIGGSFIELD_API_KEY_SECRET=
MAIL_URL=
MAIL_FROM=XPLORA DARIÉN <reservas@$DOMAIN>
EOF
  sudo chmod 600 .env
fi

echo "==> Copia de seguridad diaria (03:30 hora de Panamá = 08:30 UTC), 14 días de historial"
sudo tee /etc/cron.d/xplora-backup >/dev/null <<EOF
# Copia diaria de XPLORA DARIÉN: base de datos + archivos subidos. Ver infrastructure/server/backup.sh
30 8 * * * root $APP_DIR/infrastructure/server/backup.sh >> /var/log/xplora-backup.log 2>&1
EOF
sudo chmod 644 /etc/cron.d/xplora-backup

echo "==> Construyendo y arrancando (la primera vez tarda 15-30 min)"
sudo docker compose -f docker-compose.yml -f docker-compose.server.yml up -d --build

echo
echo "LISTO: https://$(grep '^DOMAIN=' .env | cut -d= -f2)"
