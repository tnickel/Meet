#!/bin/bash
# Aufruf durch certbot nach jeder Zertifikatserneuerung.
#
# Kopiert das Zertifikat für den LiveKit-Relay-Dienst (TURN) an seinen Ort und
# startet LiveKit neu, damit es das neue Zertifikat lädt.
#
# Ablage: /etc/letsencrypt/renewal-hooks/deploy/livekit-certs.sh  (ausführbar)
# Einmalig: mkdir -p /etc/livekit/certs
#
# Die Pfade lassen sich für Tests per Umgebungsvariable verschieben.

set -eu

CERT_NAME="meet.tnickel-ki.de"
LETSENCRYPT_DIR="${LETSENCRYPT_DIR:-/etc/letsencrypt}"
LIVEKIT_CERT_DIR="${LIVEKIT_CERT_DIR:-/etc/livekit/certs}"
MEET_DIR="${MEET_DIR:-/opt/meet}"
COMPOSE_CMD="${COMPOSE_CMD:-docker compose}"

# Nur reagieren, wenn es um das Zertifikat von Meet geht
[ "${RENEWED_LINEAGE:-}" = "${LETSENCRYPT_DIR}/live/${CERT_NAME}" ] || exit 0

LIVE_DIR="${LETSENCRYPT_DIR}/live/${CERT_NAME}"
[ -f "${LIVE_DIR}/fullchain.pem" ] || exit 0
# Nichts tun, wenn Meet noch gar nicht installiert ist
[ -f "${MEET_DIR}/docker-compose.yml" ] || exit 0

# Unverändertes Zertifikat: LiveKit nicht ohne Grund neu starten
if cmp -s "${LIVE_DIR}/fullchain.pem" "${LIVEKIT_CERT_DIR}/fullchain.pem" 2> /dev/null \
    && cmp -s "${LIVE_DIR}/privkey.pem" "${LIVEKIT_CERT_DIR}/privkey.pem" 2> /dev/null; then
    exit 0
fi

install -d -m 0750 "${LIVEKIT_CERT_DIR}"
install -m 0640 "${LIVE_DIR}/fullchain.pem" "${LIVEKIT_CERT_DIR}/fullchain.pem"
install -m 0640 "${LIVE_DIR}/privkey.pem" "${LIVEKIT_CERT_DIR}/privkey.pem"

cd "${MEET_DIR}" && ${COMPOSE_CMD} restart livekit
