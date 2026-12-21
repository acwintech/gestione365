# Trasforma in condivisa la casella di un utente che se ne va, per Gestione 365. SCRIVE su Exchange.
# La posta resta, nessuno entra più con le credenziali dell'utente; licenza e blocco dell'accesso li fa poi Graph.
#
# Input:  token Exchange (https://outlook.office365.com) sulla PRIMA RIGA DI STDIN, mai in argomenti o env
#         $env:EXO_UPN = UPN dell'account con cui ci si collega
#         $env:TARGET_UPN = la casella da trasformare
# Output: una riga "@@result {json}" su stdout alla fine (il resto di stdout va ignorato)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$out = [ordered]@{ ok = $false }
try {
    $token = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($token)) { throw 'Token Exchange mancante su stdin' }
    if ([string]::IsNullOrWhiteSpace($env:EXO_UPN)) { throw 'EXO_UPN mancante' }
    if ([string]::IsNullOrWhiteSpace($env:TARGET_UPN)) { throw 'TARGET_UPN mancante' }

    Import-Module ExchangeOnlineManagement
    # con l'accesso partner (GDAP) EXO_ORG è il tenant del cliente: senza, l'UPN dell'account partner instrada la
    # sessione sui server del tenant partner, dove le letture passano e le scritture no (exchange.ts, ExoAccount)
    $exoTarget = if ($env:EXO_ORG) { @{ DelegatedOrganization = $env:EXO_ORG } } else { @{ UserPrincipalName = $env:EXO_UPN } }
    Connect-ExchangeOnline -AccessToken $token @exoTarget -ShowBanner:$false
    $token = $null

    $mbx = Get-EXOMailbox -Identity $env:TARGET_UPN -Properties RecipientTypeDetails, ArchiveStatus
    $before = [string]$mbx.RecipientTypeDetails
    if ($before -ne 'SharedMailbox') {
        if ($before -ne 'UserMailbox') { throw "La casella è di tipo ${before}: si trasformano solo le caselle utente" }
        Set-Mailbox -Identity $env:TARGET_UPN -Type Shared
    }
    # Exchange applica il cambio in pochi secondi: si rilegge per esserne certi
    $after = $before
    for ($i = 0; $i -lt 10 -and $after -ne 'SharedMailbox'; $i++) {
        Start-Sleep -Seconds 3
        $after = [string](Get-EXOMailbox -Identity $env:TARGET_UPN -Properties RecipientTypeDetails).RecipientTypeDetails
    }
    if ($after -ne 'SharedMailbox') { throw "Exchange non ha ancora reso condivisa la casella (tipo: $after): riprova tra qualche minuto" }

    $stats = $null
    try { $stats = Get-EXOMailboxStatistics -Identity $env:TARGET_UPN } catch { }
    $bytes = $null
    if ($stats -and $stats.TotalItemSize) {
        $m = [regex]::Match([string]$stats.TotalItemSize, '\(([\d,\.]+) bytes\)')
        if ($m.Success) { $bytes = [int64]($m.Groups[1].Value -replace '[,\.]', '') }
    }

    $out.wasShared = ($before -eq 'SharedMailbox')
    $out.sizeBytes = $bytes
    $out.archive = ([string]$mbx.ArchiveStatus -eq 'Active')
    $out.ok = $true
}
catch {
    $out.error = $_.Exception.Message
}
finally {
    try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch { }
}
[Console]::Out.WriteLine('@@result ' + ($out | ConvertTo-Json -Depth 5 -Compress))
