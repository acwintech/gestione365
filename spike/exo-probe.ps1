# Spike Fase 0 — verifica che Connect-ExchangeOnline accetti il token ottenuto dall'app
# e che i cmdlet usati dal report funzionino. SOLO LETTURA.
# Input (variabili d'ambiente, mai sulla riga di comando):
#   EXO_TOKEN  access token per https://outlook.office365.com
#   EXO_UPN    UPN dell'admin che ha fatto login
# Output: un solo oggetto JSON su stdout.
#   --selftest: niente connessione, verifica solo modulo e parametro -AccessToken.
param([switch]$SelfTest)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $true; pwsh = $PSVersionTable.PSVersion.ToString(); exoModule = $null; steps = @() }

function Step {
    param([string]$Name, [scriptblock]$Block)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
        $data = & $Block
        $script:out.steps += [ordered]@{ name = $Name; ok = $true; ms = $sw.ElapsedMilliseconds; data = $data }
    } catch {
        $script:out.ok = $false
        $script:out.steps += [ordered]@{ name = $Name; ok = $false; ms = $sw.ElapsedMilliseconds; error = $_.Exception.Message }
    }
}

Step 'Import-Module ExchangeOnlineManagement' {
    Import-Module ExchangeOnlineManagement
    $script:out.exoModule = (Get-Module ExchangeOnlineManagement).Version.ToString()
    [ordered]@{ accessTokenParam = (Get-Command Connect-ExchangeOnline).Parameters.ContainsKey('AccessToken') }
}

if (-not $SelfTest) {
    Step 'Connect-ExchangeOnline -AccessToken' {
        Connect-ExchangeOnline -AccessToken $env:EXO_TOKEN -UserPrincipalName $env:EXO_UPN -ShowBanner:$false
        'connesso'
    }

    if ($out.ok) {
        Step 'Get-OrganizationConfig' {
            $o = Get-OrganizationConfig
            [ordered]@{ name = [string]$o.Name; autoExpandingArchive = [string]$o.AutoExpandingArchiveEnabled; autoArchivingThreshold = [string]$o.AutoArchivingThresholdPercentage }
        }
        Step 'Get-EXOMailbox (prime 5)' {
            @(Get-EXOMailbox -ResultSize 5 -RecipientTypeDetails UserMailbox, SharedMailbox -Properties ArchiveGuid, RetentionPolicy, RecipientTypeDetails |
                ForEach-Object { [ordered]@{ upn = [string]$_.UserPrincipalName; tipo = [string]$_.RecipientTypeDetails; archivio = ([string]$_.ArchiveGuid -notmatch '^0{8}-'); policy = [string]$_.RetentionPolicy } })
        }
        Step 'Get-RetentionPolicy / Get-RetentionPolicyTag' {
            [ordered]@{
                policy = @(Get-RetentionPolicy | ForEach-Object { [ordered]@{ name = [string]$_.Name; links = @($_.RetentionPolicyTagLinks | ForEach-Object { [string]$_ }) } })
                tag    = @(Get-RetentionPolicyTag | ForEach-Object { [ordered]@{ name = [string]$_.Name; type = [string]$_.Type; action = [string]$_.RetentionAction; age = [string]$_.AgeLimitForRetention; enabled = if ($null -eq $_.RetentionEnabled) { '(assente)' } else { [string]$_.RetentionEnabled } } })
            }
        }
        $arch = $null
        try { $arch = @(Get-EXOMailbox -ResultSize 50 -RecipientTypeDetails UserMailbox, SharedMailbox -Properties ArchiveGuid | Where-Object { [string]$_.ArchiveGuid -notmatch '^0{8}-' }) | Select-Object -First 1 } catch {}
        if ($arch) {
            $id = [string]$arch.ExternalDirectoryObjectId
            Step "Get-EXOMailboxStatistics -Archive ($($arch.UserPrincipalName))" {
                $s = Get-EXOMailboxStatistics -Identity $id -Archive
                [ordered]@{ totalItemSize = [string]$s.TotalItemSize; items = $s.ItemCount }
            }
            Step 'Export-MailboxDiagnosticLogs (ELCLastSuccessTimestamp)' {
                $xml = [xml](Export-MailboxDiagnosticLogs -Identity $id -ExtendedProperties).MailboxLog
                [ordered]@{ raw = [string](($xml.Properties.MailboxTable.Property | Where-Object Name -eq 'ELCLastSuccessTimestamp').Value); culture = (Get-Culture).Name }
            }
            Step 'Get-Mailbox PersistedCapabilities' {
                $m = Get-Mailbox -Identity $id
                [ordered]@{ persistedCapabilities = @($m.PersistedCapabilities | ForEach-Object { [string]$_ }); skuAssigned = [string]$m.SKUAssigned }
            }
        }
    }
    try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch {}
}

$out | ConvertTo-Json -Depth 8 -Compress
