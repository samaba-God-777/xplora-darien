#!/usr/bin/env bash
# Copia de seguridad diaria del servidor (base de datos + archivos subidos) con rotación.
#
# Lo instala setup.sh en /etc/cron.d/xplora-backup (todos los días a las 03:30 de Panamá).
# Manual:      sudo /opt/xplora-darien/infrastructure/server/backup.sh
# Registro:    /var/log/xplora-backup.log
# Copias en:   /var/backups/xplora   (db-AAAAMMDD-HHMM.dump y files-AAAAMMDD-HHMM.tgz)
#
# Restaurar la base (detiene la web unos segundos):
#   cd /opt/xplora-darien && C="sudo docker compose -f docker-compose.yml -f docker-compose.server.yml"
#   $C stop api web
#   $C exec -T db sh -c 'dropdb -U "$POSTGRES_USER" --force xplora_darien && createdb -U "$POSTGRES_USER" xplora_darien'
#   $C exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d xplora_darien --no-owner' < /var/backups/xplora/db-AAAAMMDD-HHMM.dump
#   $C up -d api web
# Restaurar los archivos:
#   sudo docker run --rm -v xplora-darien_storage:/data -v /var/backups/xplora:/in alpine \
#     sh -c 'tar -xzf /in/files-AAAAMMDD-HHMM.tgz -C /data && chown -R 10001 /data'
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/xplora-darien}"
DEST="${BACKUP_DIR:-/var/backups/xplora}"
KEEP_DAYS="${KEEP_DAYS:-14}"
stamp="$(date +%Y%m%d-%H%M)"

log() { echo "$(date '+%F %T') $*"; }

mkdir -p "$DEST"
chmod 700 "$DEST"
cd "$APP_DIR"
C=(docker compose -f docker-compose.yml -f docker-compose.server.yml)

log "Copia de la base de datos..."
db="$DEST/db-$stamp.dump"
"${C[@]}" exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d xplora_darien -Fc' > "$db.tmp"
# Verificación: el archivo debe poder leerse con pg_restore; si no, no se da por buena.
if ! "${C[@]}" exec -T db pg_restore --list < "$db.tmp" > /dev/null; then
  rm -f "$db.tmp"
  log "ERROR: la copia de la base no es válida"
  exit 1
fi
mv "$db.tmp" "$db"
chmod 600 "$db"

log "Copia de los archivos subidos (fotos de opiniones, videos generados, pósters)..."
files="$DEST/files-$stamp.tgz"
docker run --rm -v xplora-darien_storage:/data:ro -v "$DEST":/out alpine \
  tar -czf "/out/files-$stamp.tgz.tmp" -C /data .
mv "$files.tmp" "$files"
chmod 600 "$files"

log "Rotación: se conservan $KEEP_DAYS días"
find "$DEST" -maxdepth 1 \( -name 'db-*.dump' -o -name 'files-*.tgz' \) -mtime +"$KEEP_DAYS" -print -delete
find "$DEST" -maxdepth 1 -name '*.tmp' -mmin +120 -delete

free_pct=$(df --output=pcent "$DEST" | tail -1 | tr -dc '0-9')
if [ "$free_pct" -ge 90 ]; then
  log "AVISO: el disco está al ${free_pct}% de uso"
fi
log "OK: $(du -h "$db" | cut -f1) base, $(du -h "$files" | cut -f1) archivos · total $(du -sh "$DEST" | cut -f1)"
