#!/bin/bash
# Deploy del portale sulla VM: ssh wincare-vm /srv/stack/gestione365/app/deploy/deploy.sh
set -euo pipefail
cd /srv/stack/gestione365/app
git pull --ff-only origin main
docker compose -f deploy/docker-compose.yml build gestione365
docker compose -f deploy/docker-compose.yml up -d --force-recreate gestione365
docker image prune -f >/dev/null
for i in $(seq 1 20); do
  if docker exec gestione365 wget -qO- http://127.0.0.1:3000/healthz >/dev/null 2>&1; then
    echo "Deploy completato: $(git log -1 --format='%h %s')"
    exit 0
  fi
  sleep 1
done
echo "Il container non risponde: docker logs --tail 50 gestione365" >&2
docker logs --tail 50 gestione365 >&2
exit 1
