# Impostazioni del tenant lette da Exchange per Gestione 365. SOLO LETTURA.
# Pochi cmdlet, pochi secondi: non legge le statistiche delle caselle (quello è mailboxes.ps1).
# Le regole sono in src/core/tenant.ts: qui solo i dati grezzi.
#
# Input:  token Exchange (https://outlook.office365.com) sulla PRIMA RIGA DI STDIN, mai in argomenti o env
#         $env:EXO_UPN = UPN dell'admin che ha fatto login
# Output: una riga "@@result {json}" su stdout alla fine (il resto di stdout va ignorato:
#         il modulo Exchange può scrivere avvisi sull'host)
# Ogni parte è letta da sola: se un cmdlet è negato, il suo campo resta null e il motivo va in warnings.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Test-True($v) { return ([string]$v -eq 'True') }

$out = [ordered]@{ ok = $false; pwsh = $PSVersionTable.PSVersion.ToString(); module = $null }
try {
    $token = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($token)) { throw 'Token Exchange mancante su stdin' }
    if ([string]::IsNullOrWhiteSpace($env:EXO_UPN)) { throw 'EXO_UPN mancante' }

    Import-Module ExchangeOnlineManagement
    $out.module = (Get-Module ExchangeOnlineManagement).Version.ToString()
    # con l'accesso partner (GDAP) EXO_ORG è il tenant del cliente: senza, l'UPN dell'account partner instrada la
    # sessione sui server del tenant partner, dove le letture passano e le scritture no (exchange.ts, ExoAccount)
    $exoTarget = if ($env:EXO_ORG) { @{ DelegatedOrganization = $env:EXO_ORG } } else { @{ UserPrincipalName = $env:EXO_UPN } }
    Connect-ExchangeOnline -AccessToken $token @exoTarget -ShowBanner:$false
    $token = $null

    $warnings = [System.Collections.Generic.List[string]]::new()

    $org = $null
    try {
        $o = Get-OrganizationConfig
        $thr = $null
        if ($o.PSObject.Properties.Name -contains 'AutoArchivingThresholdPercentage' -and $null -ne $o.AutoArchivingThresholdPercentage) { $thr = [int]$o.AutoArchivingThresholdPercentage }
        $org = [ordered]@{ autoExpandingArchive = (Test-True $o.AutoExpandingArchiveEnabled); autoArchivingThreshold = $thr }
    } catch { $warnings.Add("Configurazione dell'organizzazione non letta: $($_.Exception.Message)") }

    $accepted = @()
    try { $accepted = @(Get-AcceptedDomain | ForEach-Object { [string]$_.DomainName }) }
    catch { $warnings.Add("Domini accettati non letti: $($_.Exception.Message)") }

    $smtpAuthDisabled = $null
    try { $smtpAuthDisabled = Test-True (Get-TransportConfig).SmtpClientAuthenticationDisabled }
    catch { $warnings.Add("SMTP AUTH non letto: $($_.Exception.Message)") }

    $outboundSpam = $null
    try {
        $outboundSpam = @(Get-HostedOutboundSpamFilterPolicy | ForEach-Object {
            [ordered]@{ name = [string]$_.Name; isDefault = (Test-True $_.IsDefault); autoForwarding = [string]$_.AutoForwardingMode }
        })
    } catch { $warnings.Add("Policy anti-spam in uscita non lette: $($_.Exception.Message)") }

    $unifiedAudit = $null
    try { $unifiedAudit = Test-True (Get-AdminAuditLogConfig).UnifiedAuditLogIngestionEnabled }
    catch { $warnings.Add("Audit log non letto: $($_.Exception.Message)") }

    $dkim = $null
    try {
        $dkim = @(Get-DkimSigningConfig | ForEach-Object {
            [ordered]@{
                domain    = [string]$_.Domain
                enabled   = (Test-True $_.Enabled)
                status    = [string]$_.Status
                selector1 = if ($_.Selector1CNAME) { [string]$_.Selector1CNAME } else { $null }
                selector2 = if ($_.Selector2CNAME) { [string]$_.Selector2CNAME } else { $null }
            }
        })
    } catch { $warnings.Add("Configurazione DKIM non letta: $($_.Exception.Message)") }

    # Policy di conservazione e caselle a cui sono assegnate. RetentionPolicy della casella arriva come
    # nome o come percorso «tenant/nome»; vuoto = vale la predefinita.
    $policies = $null
    try {
        $counts = @{}
        Get-EXOMailbox -ResultSize Unlimited -RecipientTypeDetails UserMailbox, SharedMailbox -Properties RetentionPolicy | ForEach-Object {
            $k = ([string]$_.RetentionPolicy -split '[\\/]')[-1].Trim()
            $counts[$k] = 1 + [int]$counts[$k]
        }
        $policies = @(Get-RetentionPolicy | ForEach-Object {
            $isDefault = Test-True $_.IsDefault
            $n = [int]$counts[[string]$_.Name]
            if ($isDefault) { $n += [int]$counts[''] }
            [ordered]@{ name = [string]$_.Name; isDefault = $isDefault; mailboxes = $n }
        })
    } catch { $warnings.Add("Policy di conservazione non lette: $($_.Exception.Message)") }

    $out.ok = $true
    $out.org = $org
    $out.acceptedDomains = $accepted
    $out.smtpAuthDisabled = $smtpAuthDisabled
    $out.outboundSpam = $outboundSpam
    $out.unifiedAudit = $unifiedAudit
    $out.dkim = $dkim
    $out.policies = $policies
    $out.warnings = $warnings
} catch {
    $out.ok = $false
    $out.error = $_.Exception.Message
} finally {
    try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch {}
}
[Console]::Out.WriteLine('@@result ' + ($out | ConvertTo-Json -Depth 8 -Compress))
