#!/usr/bin/env bash
# Esegue il report legacy sul Mac con il PowerShell portatile del progetto (niente da installare).
#   ./scripts/report.sh -ClientName "Notaio Pancrazi"
#   ./scripts/report.sh -ClientName "Notaio Pancrazi" -Device    # se il browser non si apre
# I report finiscono nella cartella corrente (Report_Mailbox_<data>/).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PWSH="$ROOT/resources/pwsh/pwsh"
[[ -x "$PWSH" ]] || { echo "PowerShell portatile assente: npm run fetch-pwsh" >&2; exit 1; }
export PSModulePath="$ROOT/resources/modules:$ROOT/resources/pwsh/Modules"
export POWERSHELL_TELEMETRY_OPTOUT=1 POWERSHELL_UPDATECHECK=Off
exec "$PWSH" -NoLogo -NoProfile -File "$ROOT/legacy/Report-M365Mailbox.ps1" "$@"
