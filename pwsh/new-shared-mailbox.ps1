# Crea una casella condivisa e dà l'accesso alle persone che la useranno, per Gestione 365. SCRIVE su Exchange.
# Una casella condivisa non ha licenza (fino a 50 GB) né password da usare: ci si entra dalla propria casella.
#
# Input:  token Exchange (https://outlook.office365.com) sulla PRIMA RIGA DI STDIN, mai in argomenti o env
#         $env:EXO_UPN        = UPN dell'account con cui ci si collega
#         $env:SHARED_NAME    = nome visualizzato
#         $env:SHARED_ALIAS   = alias (la parte prima della @)
#         $env:SHARED_ADDRESS = indirizzo principale
#         $env:SHARED_MEMBERS = chi la usa: UPN separati da virgola (accesso completo e «invia come»), anche vuoto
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
    foreach ($v in 'EXO_UPN', 'SHARED_NAME', 'SHARED_ALIAS', 'SHARED_ADDRESS') {
        if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($v))) { throw "$v mancante" }
    }

    Import-Module ExchangeOnlineManagement
    # con l'accesso partner (GDAP) EXO_ORG è il tenant del cliente: senza, l'UPN dell'account partner instrada la
    # sessione sui server del tenant partner, dove le letture passano e le scritture no (exchange.ts, ExoAccount)
    $exoTarget = if ($env:EXO_ORG) { @{ DelegatedOrganization = $env:EXO_ORG } } else { @{ UserPrincipalName = $env:EXO_UPN } }
    Connect-ExchangeOnline -AccessToken $token @exoTarget -ShowBanner:$false
    $token = $null

    $taken = Get-EXORecipient -Identity $env:SHARED_ADDRESS -ErrorAction SilentlyContinue
    if ($taken) { throw "L'indirizzo $($env:SHARED_ADDRESS) c'è già nel tenant ($($taken.RecipientTypeDetails))" }

    # Name dev'essere unico nel tenant: l'alias lo è già (lo controlla l'indirizzo); quello che si vede è DisplayName
    $mbx = New-Mailbox -Shared -Name $env:SHARED_ALIAS -DisplayName $env:SHARED_NAME -Alias $env:SHARED_ALIAS -PrimarySmtpAddress $env:SHARED_ADDRESS
    $out.upn = [string]$mbx.UserPrincipalName
    $out.address = [string]$mbx.PrimarySmtpAddress
    # l'id dell'utente in Entra: serve a Graph per bloccare l'accesso diretto alla casella
    $out.userId = [string]$mbx.ExternalDirectoryObjectId

    $granted = @()
    $failed = @()
    $members = @(([string]$env:SHARED_MEMBERS).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    foreach ($m in $members) {
        try {
            Add-MailboxPermission -Identity $out.address -User $m -AccessRights FullAccess -InheritanceType All -AutoMapping $true | Out-Null
            Add-RecipientPermission -Identity $out.address -Trustee $m -AccessRights SendAs -Confirm:$false | Out-Null
            $granted += $m
        }
        catch {
            $failed += "${m}: $($_.Exception.Message)"
        }
    }
    $out.granted = $granted
    $out.failed = $failed
    $out.ok = $true
}
catch {
    $out.error = $_.Exception.Message
}
finally {
    try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch { }
}
[Console]::Out.WriteLine('@@result ' + ($out | ConvertTo-Json -Depth 5 -Compress))
