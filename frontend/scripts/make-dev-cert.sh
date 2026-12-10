#!/bin/sh
# Certificates for testing the web app on a phone over your Wi-Fi (npm run dev:https).
#
# Creates, in frontend/certs/ (never committed):
#   dev-ca.crt / dev-ca.key   a private certificate authority, made once. Install dev-ca.crt
#                              on your phone so it trusts the dev site (no warnings).
#   dev.crt / dev.key          the site's certificate, for localhost and this computer's
#                              network address(es). Re-run this script if that address changes.
set -e
cd "$(dirname "$0")/.."
mkdir -p certs
cd certs

if [ ! -f dev-ca.key ]; then
  openssl req -x509 -new -nodes -newkey rsa:2048 -sha256 -days 3650 \
    -keyout dev-ca.key -out dev-ca.crt \
    -subj "/O=Ascent Transport (development)/CN=Ascent Transport dev CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
  chmod 600 dev-ca.key
  echo "Created a development certificate authority: certs/dev-ca.crt"
fi

# localhost plus every private IPv4 address of this machine (Wi-Fi / Ethernet; skips Docker bridges)
SAN="DNS:localhost,IP:127.0.0.1"
IPS=""
for ip in $(hostname -I); do
  case "$ip" in
    192.168.*|10.*) SAN="$SAN,IP:$ip"; IPS="$IPS $ip" ;;
  esac
done

openssl req -new -nodes -newkey rsa:2048 -keyout dev.key -out dev.csr -subj "/CN=Ascent Transport dev" 2>/dev/null
printf "subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n" "$SAN" > dev.ext
# 397 days: the longest validity phones accept for a site certificate
openssl x509 -req -in dev.csr -CA dev-ca.crt -CAkey dev-ca.key -CAcreateserial -out dev.crt -days 397 -sha256 -extfile dev.ext 2>/dev/null
rm -f dev.csr dev.ext
chmod 600 dev.key

echo "Site certificate covers: localhost$IPS"
for ip in $IPS; do echo "On your phone, open:  https://$ip:5173"; done
