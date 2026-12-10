#!/usr/bin/env bash
# Scarica PowerShell portatile e il modulo ExchangeOnlineManagement DENTRO il progetto.
# Non installa nulla nel sistema: tutto finisce in resources/ (gitignorata).
#   resources/pwsh/     PowerShell 7 per macOS arm64 (tar.gz ufficiale da GitHub)
#   resources/modules/  ExchangeOnlineManagement (da PowerShell Gallery)
# Per togliere tutto: rm -rf resources/pwsh resources/modules
set -euo pipefail

PWSH_VERSION="${PWSH_VERSION:-7.7.1}"
EXO_VERSION="${EXO_VERSION:-3.11.1}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PWSH_DIR="$ROOT/resources/pwsh"
MOD_DIR="$ROOT/resources/modules"

case "$(uname -m)" in
  arm64)  ARCH="osx-arm64" ;;
  x86_64) ARCH="osx-x64" ;;
  *) echo "Architettura non supportata: $(uname -m)" >&2; exit 1 ;;
esac

if [[ -x "$PWSH_DIR/pwsh" ]] && "$PWSH_DIR/pwsh" -NoLogo -NoProfile -Command '$PSVersionTable.PSVersion.ToString()' | grep -qx "$PWSH_VERSION"; then
  echo "PowerShell $PWSH_VERSION già presente"
else
  URL="https://github.com/PowerShell/PowerShell/releases/download/v${PWSH_VERSION}/powershell-${PWSH_VERSION}-${ARCH}.tar.gz"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  echo "Scarico $URL"
  curl -fL --progress-bar -o "$TMP/pwsh.tar.gz" "$URL"
  rm -rf "$PWSH_DIR"; mkdir -p "$PWSH_DIR"
  tar -xzf "$TMP/pwsh.tar.gz" -C "$PWSH_DIR"
  chmod +x "$PWSH_DIR/pwsh"
fi

mkdir -p "$MOD_DIR"
if [[ -d "$MOD_DIR/ExchangeOnlineManagement/$EXO_VERSION" ]]; then
  echo "ExchangeOnlineManagement $EXO_VERSION già presente"
else
  echo "Scarico ExchangeOnlineManagement $EXO_VERSION"
  "$PWSH_DIR/pwsh" -NoLogo -NoProfile -NonInteractive -Command "
    \$ErrorActionPreference = 'Stop'
    Save-PSResource -Name ExchangeOnlineManagement -Version '$EXO_VERSION' -Path '$MOD_DIR' -Repository PSGallery -TrustRepository
  "
fi

echo
"$PWSH_DIR/pwsh" -NoLogo -NoProfile -NonInteractive -Command "
  # solo i moduli del progetto + quelli di base di questo pwsh: niente moduli dell'utente
  \$env:PSModulePath = '$MOD_DIR' + [IO.Path]::PathSeparator + (Join-Path \$PSHOME 'Modules')
  Import-Module ExchangeOnlineManagement -ErrorAction Stop
  'PowerShell ' + \$PSVersionTable.PSVersion + ' · ExchangeOnlineManagement ' + (Get-Module ExchangeOnlineManagement).Version
"
du -sh "$PWSH_DIR" "$MOD_DIR"
