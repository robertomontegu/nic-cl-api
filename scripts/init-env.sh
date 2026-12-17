#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
if [ -e .env ]; then
  echo '.env already exists. Leaving it unchanged.'
  exit 0
fi
key=$(openssl rand -hex 32)
set -C
sed "s/^API_KEY=$/API_KEY=$key/" .env.example > .env
echo 'Created .env in mock mode.'
