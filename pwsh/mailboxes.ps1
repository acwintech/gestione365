# Raccolta dati delle caselle per Gestione 365. SOLO LETTURA.
# Porting della raccolta di legacy/Report-M365Mailbox.ps1: qui solo i dati grezzi, le regole sono in
# src/core/mailboxes.ts.
#
# Input:  token Exchange (https://outlook.office365.com) sulla PRIMA RIGA DI STDIN, mai in argomenti o env
#         $env:EXO_UPN = UPN dell'admin che ha fatto login
# Output: righe "@@p {json}" su stderr per l'avanzamento
#         una riga "@@result {json}" su stdout alla fine (il resto di stdout va ignorato:
#         il modulo Exchange può scrivere avvisi sull'host)
param([switch]$SkipElc)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$inv = [System.Globalization.CultureInfo]::InvariantCulture
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Send-Progress([string]$Phase, [int]$Done, [int]$Total, [string]$Current) {
    $p = [ordered]@{ phase = $Phase; done = $Done; total = $Total; current = $Current }
    [Console]::Error.WriteLine('@@p ' + ($p | ConvertTo-Json -Compress))
}

function Send-Result($Obj) {
    [Console]::Out.WriteLine('@@result ' + ($Obj | ConvertTo-Json -Depth 8 -Compress))
}

#region ---------- helper (dallo script originale) ----------
function ConvertTo-Bytes {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value.PSObject.Methods.Name -contains 'ToBytes') { try { return [int64]$Value.ToBytes() } catch {} }
    if ($Value.PSObject.Properties.Name -contains 'Value' -and $Value.Value -and
        $Value.Value.PSObject.Methods.Name -contains 'ToBytes') { try { return [int64]$Value.Value.ToBytes() } catch {} }
    $s = [string]$Value
    if ($s -match 'Unlimited|Illimitat') { return $null }
    if ($s -match '\(([\d\.,\s ]+)\s*byte') { return [int64]($Matches[1] -replace '[^\d]', '') }
    return $null
}

function Get-AgeDays { param($v)
    # AgeLimitForRetention: TimeSpan/EnhancedTimeSpan, oppure stringa "730.00:00:00" via REST
    if ($null -eq $v) { return $null }
    if ($v -is [timespan]) { return [int]$v.TotalDays }
    foreach ($p in 'TotalDays', 'Days') {
        if ($v.PSObject.Properties.Name -contains $p -and $null -ne $v.$p) { try { return [int][math]::Floor([double]$v.$p) } catch {} }
    }
    $s = [string]$v
    if ($s -match '^\s*(\d+)(\.|\s*$)') { return [int]$Matches[1] }
    $ts = [timespan]::Zero
    if ([timespan]::TryParse($s, [ref]$ts)) { return [int]$ts.TotalDays }
    return $null
}

function ConvertFrom-ElcDate { param([string]$s)
    # Exchange formatta la data nella cultura della sessione (it-IT: "09/12/2026 06:44:00"):
    # prima la cultura corrente, poi l'invariante; una data nel futuro = giorno e mese invertiti.
    if ([string]::IsNullOrWhiteSpace($s)) { return $null }
    $limit = (Get-Date).ToUniversalTime().AddDays(1)
    $cultures = if ($s -match '\b(AM|PM)\b') { @([System.Globalization.CultureInfo]::GetCultureInfo('en-US')) } else { @([System.Globalization.CultureInfo]::CurrentCulture, $inv) }
    foreach ($c in $cultures) {
        $d = [datetime]::MinValue
        if ([datetime]::TryParse($s, $c, [System.Globalization.DateTimeStyles]::AssumeUniversal -bor [System.Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$d) -and $d -le $limit) { return $d }
    }
    return $null
}

function Get-ElcInfo([string]$Identity) {
    $r = [ordered]@{ lastRun = $null; archivedLastRun = $null; error = $null }
    try {
        $log = Export-MailboxDiagnosticLogs -Identity $Identity -ExtendedProperties -ErrorAction Stop
        $props = ([xml]$log.MailboxLog).Properties.MailboxTable.Property
        $d = ConvertFrom-ElcDate (($props | Where-Object Name -eq 'ELCLastSuccessTimestamp').Value)
        if ($d) {
            $r.lastRun = $d.ToString('yyyy-MM-ddTHH:mm:ssZ', $inv)
            $a = ($props | Where-Object Name -eq 'ElcLastRunArchivedFromRootItemCount').Value
            if ($null -ne $a -and $a -ne '') { $r.archivedLastRun = [int]$a }
        }
    } catch { $r.error = $_.Exception.Message }
    return $r
}

# Statistiche di una casella. Con i GUID di casella e database la risposta arriva in ~0,15 s; con -Identity ne servono ~4
# (43 caselle: 4 minuti e mezzo). Se i GUID mancano o non valgono più (casella spostata di database), si usa -Identity.
function Get-Stats($Mbx, [string]$Id, [switch]$Archive) {
    if ($Mbx.ExchangeGuid -and $Mbx.DatabaseGuid) {
        try {
            $s = Get-EXOMailboxStatistics -ExchangeGuid $Mbx.ExchangeGuid -DatabaseGuid $Mbx.DatabaseGuid -Archive:$Archive -ErrorAction Stop
            if ($s) { return $s }
        } catch {}
    }
    return Get-EXOMailboxStatistics -Identity $Id -Archive:$Archive -ErrorAction Stop
}

function Test-True($v) { return ([string]$v -eq 'True') }
#endregion

$out = [ordered]@{ ok = $false; pwsh = $PSVersionTable.PSVersion.ToString(); module = $null; culture = (Get-Culture).Name }
try {
    $token = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($token)) { throw 'Token Exchange mancante su stdin' }
    if ([string]::IsNullOrWhiteSpace($env:EXO_UPN)) { throw 'EXO_UPN mancante' }

    Send-Progress 'connessione' 0 0 ''
    Import-Module ExchangeOnlineManagement
    $out.module = (Get-Module ExchangeOnlineManagement).Version.ToString()
    # con l'accesso partner (GDAP) EXO_ORG è il tenant del cliente: senza, l'UPN dell'account partner instrada la
    # sessione sui server del tenant partner, dove le letture passano e le scritture no (exchange.ts, ExoAccount)
    $exoTarget = if ($env:EXO_ORG) { @{ DelegatedOrganization = $env:EXO_ORG } } else { @{ UserPrincipalName = $env:EXO_UPN } }
    Connect-ExchangeOnline -AccessToken $token @exoTarget -ShowBanner:$false
    $token = $null

    Send-Progress 'configurazione' 0 0 ''
    $org = Get-OrganizationConfig
    $thr = $null
    if ($org.PSObject.Properties.Name -contains 'AutoArchivingThresholdPercentage' -and $null -ne $org.AutoArchivingThresholdPercentage) { $thr = [int]$org.AutoArchivingThresholdPercentage }
    $warnings = [System.Collections.Generic.List[string]]::new()

    $accepted = @(Get-AcceptedDomain | ForEach-Object { [string]$_.DomainName })

    $tags = @(Get-RetentionPolicyTag -ErrorAction SilentlyContinue | ForEach-Object {
        [ordered]@{
            name    = [string]$_.Name
            keys    = @([string]$_.Name, [string]$_.Identity, [string]$_.Guid, [string]$_.DistinguishedName)
            type    = [string]$_.Type
            action  = [string]$_.RetentionAction
            days    = Get-AgeDays $_.AgeLimitForRetention
            enabled = ([string]$_.RetentionEnabled -ne 'False')
        }
    })
    $policies = @(Get-RetentionPolicy -ErrorAction SilentlyContinue | ForEach-Object {
        [ordered]@{ name = [string]$_.Name; isDefault = (Test-True $_.IsDefault); links = @($_.RetentionPolicyTagLinks | ForEach-Object { [string]$_ }) }
    })

    Send-Progress 'caselle' 0 0 'elenco'
    $props = 'ArchiveGuid','ArchiveQuota','AutoExpandingArchiveEnabled','RetentionPolicy','RetentionHoldEnabled',
             'ElcProcessingDisabled','LitigationHoldEnabled','ProhibitSendReceiveQuota','RecoverableItemsQuota',
             'UserPrincipalName','PrimarySmtpAddress','DisplayName','RecipientTypeDetails','ExternalDirectoryObjectId',
             'ForwardingSmtpAddress','ForwardingAddress','DeliverToMailboxAndForward','ExchangeGuid','DatabaseGuid'
    $mbxs = @(Get-EXOMailbox -ResultSize Unlimited -RecipientTypeDetails UserMailbox, SharedMailbox -Properties $props)

    # le licenze delle condivise in una lettura sola; quelle che mancassero si leggono una per una
    $capsById = @{}
    if (@($mbxs | Where-Object { [string]$_.RecipientTypeDetails -eq 'SharedMailbox' }).Count) {
        try {
            Get-Mailbox -RecipientTypeDetails SharedMailbox -ResultSize Unlimited -ErrorAction Stop | ForEach-Object {
                $capsById[[string]$_.ExternalDirectoryObjectId] = @($_.PersistedCapabilities | ForEach-Object { [string]$_ } | Where-Object { $_ })
            }
        } catch {}
    }

    $rows = [System.Collections.Generic.List[object]]::new()
    $i = 0
    foreach ($m in $mbxs) {
        $i++
        Send-Progress 'caselle' $i $mbxs.Count ([string]$m.PrimarySmtpAddress)
        $id = if ($m.ExternalDirectoryObjectId) { [string]$m.ExternalDirectoryObjectId } else { [string]$m.PrimarySmtpAddress }

        $statsError = $null
        $st = $null; try { $st = Get-Stats $m $id } catch { $statsError = $_.Exception.Message }

        $hasArchive = ($m.ArchiveGuid -and ([guid][string]$m.ArchiveGuid) -ne [guid]::Empty)
        $archBytes = $null; $archItems = $null
        if ($hasArchive) {
            try {
                $ast = Get-Stats $m $id -Archive
                $archBytes = [int64](ConvertTo-Bytes $ast.TotalItemSize) + [int64](ConvertTo-Bytes $ast.TotalDeletedItemSize)
                $archItems = $ast.ItemCount
            } catch {}
        }

        $shared = ([string]$m.RecipientTypeDetails -eq 'SharedMailbox')
        $caps = $null
        if ($shared -and $capsById.ContainsKey($id)) { $caps = $capsById[$id] }
        elseif ($shared) {
            try { $caps = @((Get-Mailbox -Identity $id -ErrorAction Stop).PersistedCapabilities | ForEach-Object { [string]$_ } | Where-Object { $_ }) } catch { $caps = $null }
        }

        $fwd = $null
        if ($m.ForwardingAddress) {
            $fwd = [ordered]@{ name = [string]$m.ForwardingAddress; smtp = $null; type = '' }
            try {
                $rcp = Get-Recipient -Identity ([string]$m.ForwardingAddress) -ErrorAction Stop
                $fwd.name = [string]$rcp.DisplayName
                $fwd.smtp = [string]$rcp.PrimarySmtpAddress
                $fwd.type = [string]$rcp.RecipientTypeDetails
            } catch {}
        }

        $elc = $null
        if ($hasArchive -and -not $SkipElc) { $elc = Get-ElcInfo $id }

        $rows.Add([ordered]@{
            id                = $id
            name              = [string]$m.DisplayName
            address           = [string]$m.PrimarySmtpAddress
            upn               = [string]$m.UserPrincipalName
            type              = if ($shared) { 'SharedMailbox' } else { 'UserMailbox' }
            items             = if ($st) { $st.ItemCount } else { $null }
            primaryBytes      = if ($st) { ConvertTo-Bytes $st.TotalItemSize } else { $null }
            primaryQuota      = ConvertTo-Bytes $m.ProhibitSendReceiveQuota
            recovBytes        = if ($st) { ConvertTo-Bytes $st.TotalDeletedItemSize } else { $null }
            recovQuota        = ConvertTo-Bytes $m.RecoverableItemsQuota
            archive           = [bool]$hasArchive
            archiveBytes      = $archBytes
            archiveItems      = $archItems
            archiveQuota      = if ($hasArchive) { ConvertTo-Bytes $m.ArchiveQuota } else { $null }
            autoExpanding     = (Test-True $m.AutoExpandingArchiveEnabled)
            retentionPolicy   = if ($m.RetentionPolicy) { [string]$m.RetentionPolicy } else { $null }
            retentionHold     = (Test-True $m.RetentionHoldEnabled)
            elcDisabled       = (Test-True $m.ElcProcessingDisabled)
            litigationHold    = (Test-True $m.LitigationHoldEnabled)
            forwardingSmtp    = if ($m.ForwardingSmtpAddress) { [string]$m.ForwardingSmtpAddress } else { $null }
            forwarding        = $fwd
            deliverAndForward = (Test-True $m.DeliverToMailboxAndForward)
            capabilities      = $caps
            elc               = $elc
            statsError        = $statsError
        })
    }
    if (@($rows | Where-Object { $_.statsError }).Count) { $warnings.Add("Statistiche non lette per $(@($rows | Where-Object { $_.statsError }).Count) caselle") }

    $out.ok = $true
    $out.org = [ordered]@{ autoExpandingArchive = (Test-True $org.AutoExpandingArchiveEnabled); autoArchivingThreshold = $thr }
    $out.acceptedDomains = $accepted
    $out.tags = $tags
    $out.policies = $policies
    $out.mailboxes = $rows
    $out.warnings = $warnings
} catch {
    $out.ok = $false
    $out.error = $_.Exception.Message
} finally {
    try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch {}
}
Send-Result $out
