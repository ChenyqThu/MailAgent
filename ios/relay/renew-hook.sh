#!/bin/sh
# certbot 续期后把证书交给中继，中继会自己重新读取。
[ "$RENEWED_LINEAGE" = /etc/letsencrypt/live/relay.chenge.ink ] || exit 0
install -o root -g iroh-relay -m 640 "$RENEWED_LINEAGE/fullchain.pem" "$RENEWED_LINEAGE/privkey.pem" /etc/iroh-relay/
