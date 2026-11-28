#!/usr/bin/env bash
# Configura el envío de correos (SMTP) del servidor de forma interactiva.
#
#   sudo bash /opt/xplora-darien/infrastructure/server/configure-mail.sh
#
# Pide el servidor SMTP, el usuario, la contraseña (no se muestra) y el remitente; envía un correo de prueba
# y, solo si llega a enviarse, guarda MAIL_URL y MAIL_FROM en .env y reinicia la API.
# Gmail: smtp.gmail.com, puerto 465, usuario = tu correo de Gmail, contraseña = "contraseña de aplicación"
#        (https://myaccount.google.com/apppasswords, requiere verificación en 2 pasos). El remitente debe ser ese Gmail.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/xplora-darien}"
ENV_FILE="$APP_DIR/.env"
[ "$(id -u)" -eq 0 ] || { echo "Ejecuta con sudo." >&2; exit 1; }
[ -f "$ENV_FILE" ] || { echo "No existe $ENV_FILE" >&2; exit 1; }

read -r -p "Servidor SMTP [smtp.gmail.com]: " host; host="${host:-smtp.gmail.com}"
read -r -p "Puerto (465 = SSL, 587 = STARTTLS) [465]: " port; port="${port:-465}"
read -r -p "Usuario SMTP (normalmente tu correo): " user
read -r -s -p "Contraseña SMTP (no se muestra): " pass; echo
read -r -p "Correo remitente [$user]: " from_addr; from_addr="${from_addr:-$user}"
read -r -p "Nombre del remitente [XPLORA DARIÉN]: " from_name; from_name="${from_name:-XPLORA DARIÉN}"
read -r -p "Enviar correo de prueba a [$from_addr]: " test_to; test_to="${test_to:-$from_addr}"
[ -n "$user" ] && [ -n "$pass" ] || { echo "Usuario y contraseña son obligatorios." >&2; exit 1; }

case "$port" in
  465) scheme="smtps"; curl_url="smtps://$host:$port"; curl_tls=() ;;
  *)   scheme="smtp";  curl_url="smtp://$host:$port";  curl_tls=(--ssl-reqd) ;;
esac

echo "==> Enviando correo de prueba a $test_to..."
msg="$(mktemp)"; trap 'rm -f "$msg"' EXIT
cat > "$msg" <<EOF
From: $from_name <$from_addr>
To: <$test_to>
Subject: Prueba de correo · XPLORA DARIÉN
Content-Type: text/plain; charset=UTF-8

Si recibes este mensaje, el servidor de XPLORA DARIÉN ya puede enviar correos
(avisos de reservas, pagos y confirmaciones).
EOF
# La contraseña va por un archivo temporal de curl (-K) para que no aparezca en la lista de procesos.
cfg="$(mktemp)"; chmod 600 "$cfg"; trap 'rm -f "$msg" "$cfg"' EXIT
printf 'user = "%s:%s"\n' "${user//\"/\\\"}" "${pass//\"/\\\"}" > "$cfg"
if ! curl -sS --max-time 30 "${curl_tls[@]}" --url "$curl_url" -K "$cfg" \
     --mail-from "$from_addr" --mail-rcpt "$test_to" --upload-file "$msg"; then
  echo "ERROR: no se pudo enviar. Revisa servidor, puerto, usuario y contraseña. No se cambió nada." >&2
  exit 1
fi
echo "Correo de prueba enviado."

# MAIL_URL con usuario y contraseña codificados para URL (caracteres como @ : / #).
enc() { python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }
mail_url="$scheme://$(enc "$user"):$(enc "$pass")@$host:$port"
# STARTTLS (587): el backend (lettre) exige pedir TLS de forma explícita; sin esto enviaría sin cifrar.
[ "$scheme" = "smtp" ] && mail_url="$mail_url?tls=required"
mail_from="$from_name <$from_addr>"

cp "$ENV_FILE" "$ENV_FILE.bak.$(date +%Y%m%d-%H%M%S)"
python3 - "$ENV_FILE" "$mail_url" "$mail_from" <<'PY'
import sys
path, url, sender = sys.argv[1:4]
lines = open(path, encoding="utf-8").read().splitlines()
values = {"MAIL_URL": url, "MAIL_FROM": sender}
out, seen = [], set()
for line in lines:
    key = line.split("=", 1)[0]
    if key in values:
        out.append(f"{key}={values[key]}"); seen.add(key)
    else:
        out.append(line)
out += [f"{k}={v}" for k, v in values.items() if k not in seen]
open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY
chmod 600 "$ENV_FILE" "$ENV_FILE".bak.*

echo "==> Reiniciando la API con la nueva configuración..."
cd "$APP_DIR"
docker compose -f docker-compose.yml -f docker-compose.server.yml up -d api >/dev/null
echo "Listo. Revisa Admin → Configuración: debe decir «Envío de correos activo»."
