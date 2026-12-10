<#
.SYNOPSIS
    Report occupazione caselle (utente + condivise) e stato archiviazione per uno o più tenant Microsoft 365.

.DESCRIPTION
    Per ogni tenant raccoglie:
      - dimensione e % di occupazione della casella principale e degli Elementi ripristinabili
      - stato archivio (attivo, dimensione, %, auto-expanding)
      - policy di conservazione assegnata e se contiene un tag "Sposta in archivio" automatico
      - ultima esecuzione del Managed Folder Assistant (ELCLastSuccessTimestamp) = prova che l'archiviazione gira
      - blocchi che fermano l'archiviazione (RetentionHold, ElcProcessingDisabled)
      - impostazioni di tenant (auto-expanding, soglia auto-archiving)
    Produce per ogni tenant un report HTML presentabile al cliente + CSV, e un index.html riepilogativo.

    Lo script è SOLO LETTURA: non modifica nulla nei tenant.

.REQUISITI
    Funziona su Windows e su macOS (PowerShell 7).
    macOS:  brew install --cask powershell      poi avvia con:  pwsh
    Install-Module ExchangeOnlineManagement -Scope CurrentUser   (v3.x)
    Ruolo nel tenant: Exchange Administrator (o Global Reader / View-Only Organization Management:
    in sola lettura Export-MailboxDiagnosticLogs può essere negato -> la colonna "Ultima elaborazione" sarà "n/d").

.ESEMPI
    # 1) Un cliente, login interattivo con l'admin del cliente
    .\Report-M365Mailbox.ps1 -ClientName "Rossi Srl"

    # 2) Più clienti via GDAP (login una volta col tuo account partner)
    .\Report-M365Mailbox.ps1 -Tenant rossisrl.onmicrosoft.com,bianchispa.onmicrosoft.com -UseGDAP

    # 3) Elenco clienti da CSV (colonne: Tenant,ClientName) con app-only + certificato (schedulabile)
    .\Report-M365Mailbox.ps1 -TenantFile .\clienti.csv -AppId <guid> -CertificateThumbprint <thumb>

    # 4) Stesso scenario da Mac (certificato .pfx invece del thumbprint)
    ./Report-M365Mailbox.ps1 -TenantFile ./clienti.csv -AppId <guid> -CertificateFilePath ./msp.pfx -CertificatePassword (Read-Host -AsSecureString)
#>
[CmdletBinding()]
param(
    [string[]]$Tenant,                       # es. cliente.onmicrosoft.com
    [string]$TenantFile,                     # CSV con colonne Tenant,ClientName
    [string]$ClientName,                     # nome cliente da mostrare nel report (singolo tenant)
    [switch]$UseGDAP,                        # Connect-ExchangeOnline -DelegatedOrganization
    [string]$AppId,                          # app-only (app multi-tenant con Exchange.ManageAsApp)
    [string]$CertificateThumbprint,          # solo Windows (archivio certificati)
    [string]$CertificateFilePath,            # macOS/Linux: file .pfx
    [securestring]$CertificatePassword,
    [switch]$Device,                         # login con codice dispositivo (se il browser non si apre, es. su Mac via SSH)
    [string]$OutputFolder = (Join-Path (Get-Location) ("Report_Mailbox_" + (Get-Date -Format 'yyyy-MM-dd'))),
    [int]$WarnPercent = 80,
    [int]$CritPercent = 90,
    [int]$MfaMaxDays = 10,                   # MFA gira almeno ogni 7 giorni: oltre 10 = anomalia
    [switch]$SkipMfaCheck,                   # salta Export-MailboxDiagnosticLogs (più veloce)
    [switch]$NoDisconnect                    # non disconnettere a fine tenant (utile per debug)
)

$ErrorActionPreference = 'Stop'
$inv = [System.Globalization.CultureInfo]::InvariantCulture

#region ---------- Helper ----------
function ConvertTo-Bytes {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value.PSObject.Methods.Name -contains 'ToBytes') { try { return [int64]$Value.ToBytes() } catch {} }
    if ($Value.PSObject.Properties.Name -contains 'Value' -and $Value.Value -and
        $Value.Value.PSObject.Methods.Name -contains 'ToBytes') { try { return [int64]$Value.Value.ToBytes() } catch {} }
    $s = [string]$Value
    if ($s -match 'Unlimited|Illimitat') { return $null }
    if ($s -match '\(([\d\.,\s ]+)\s*byte') { return [int64]($Matches[1] -replace '[^\d]', '') }
    return $null
}

function Format-Size {
    param([Nullable[int64]]$Bytes)
    if ($null -eq $Bytes) { return '' }
    if ($Bytes -ge 1TB) { return ('{0:N2} TB' -f ($Bytes / 1TB)) }
    if ($Bytes -ge 1GB) { return ('{0:N2} GB' -f ($Bytes / 1GB)) }
    if ($Bytes -ge 1MB) { return ('{0:N0} MB' -f ($Bytes / 1MB)) }
    return ('{0:N0} KB' -f ($Bytes / 1KB))
}

function Get-Pct { param($Used, $Quota)
    if ($null -eq $Used -or $null -eq $Quota -or $Quota -le 0) { return $null }
    return [math]::Round(($Used / $Quota) * 100, 1)
}

function Get-NameKey { param($x)
    # "nome", "GUID" o ".../Microsoft Exchange Hosted Organizations/tenant/nome" -> ultimo segmento
    if ($null -eq $x) { return $null }
    $s = ([string]$x).Trim()
    if ($s -match '[\\/]') { $s = ($s -split '[\\/]')[-1].Trim() }
    if ($s) { return $s } else { return $null }
}

function Get-AgeDays { param($v)
    # AgeLimitForRetention: TimeSpan/EnhancedTimeSpan in sessione locale, stringa "730.00:00:00" via REST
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

function Get-TagTypeLabel { param([string]$t)
    switch ($t) {
        'All'                 { 'Intera casella (predefinito)' }
        'Personal'            { 'Personale (lo applica l''utente)' }
        'Inbox'               { 'Posta in arrivo' }
        'SentItems'           { 'Posta inviata' }
        'DeletedItems'        { 'Posta eliminata' }
        'JunkEmail'           { 'Posta indesiderata' }
        'Drafts'              { 'Bozze' }
        'Outbox'              { 'Posta in uscita' }
        'RecoverableItems'    { 'Elementi ripristinabili' }
        'Calendar'            { 'Calendario' }
        'Tasks'               { 'Attività' }
        'Notes'               { 'Note' }
        'Journal'             { 'Diario' }
        'Archive'             { 'Cartella Archivio' }
        'ConversationHistory' { 'Cronologia conversazioni' }
        'SyncIssues'          { 'Problemi di sincronizzazione' }
        'RssSubscriptions'    { 'Feed RSS' }
        'Clutter'             { 'Posta secondaria' }
        default               { $t }
    }
}

function Get-TagActionLabel { param([string]$a)
    switch ($a) {
        'MoveToArchive'            { 'sposta in archivio' }
        'DeleteAndAllowRecovery'   { 'elimina (recuperabile)' }
        'PermanentlyDelete'        { 'elimina definitivamente' }
        'MarkAsPastRetentionLimit' { 'segna come scaduto' }
        default                    { $a }
    }
}

function Format-Tag { param($t)
    if (-not $t.Found) { return "tag &laquo;$(HtmlEnc $t.Name)&raquo; non trovato" }
    # età vuota o 0 = nessun limite ("Never Delete", "Personal never move to archive")
    $when = if (-not $t.Days) { ' &middot; mai' } else { " dopo $($t.Days) giorni" }
    # I tag "never" (Never Delete, Personal never move to archive) Exchange li salva con RetentionEnabled=False:
    # è così che significa "mai", non sono disattivati
    $state = if ($t.Enabled -or -not $t.Days) { '' } else { ' <span class="mut">(disattivato)</span>' }
    return "<b>$(HtmlEnc (Get-TagTypeLabel $t.Type))</b>: $(HtmlEnc (Get-TagActionLabel $t.Action))$when &middot; <span class='mut'>$(HtmlEnc $t.Name)</span>$state"
}

function Get-ExchangeLicense {
    # Licenza Exchange della casella, dedotta da PersistedCapabilities e, in mancanza, dalla quota:
    # una casella con quota >= 100 GB ha per forza Exchange Online Plan 2 (E3/E5, EXO P2).
    param($Mailbox, $PrimaryQuota)
    $caps = @()
    try {
        $full = Get-Mailbox -Identity $Mailbox.ExternalDirectoryObjectId -ErrorAction Stop
        $caps = @($full.PersistedCapabilities | ForEach-Object { [string]$_ } | Where-Object { $_ })
    } catch {}
    $plan2 = [bool]($caps -match 'BPOS_S_Enterprise') -or ($PrimaryQuota -ge 99GB)
    $eoa   = [bool]($caps -match 'BPOS_S_Archive')
    $plan1 = [bool]($caps -match 'BPOS_S_Standard')
    $label = @()
    if ($plan2) { $label += 'Exchange Plan 2' } elseif ($plan1) { $label += 'Exchange Plan 1' }
    if ($eoa)   { $label += 'Exchange Online Archiving' }
    if (-not $label.Count) { $label = @(if ($caps.Count) { $caps -join ', ' } else { 'nessuna' }) }
    return [pscustomobject]@{ Plan2 = $plan2; Archiving = $eoa; Plan1 = $plan1; Label = ($label -join ' + '); Raw = ($caps -join ', ') }
}

function ConvertFrom-ElcDate { param([string]$s)
    # Exchange formatta la data nella cultura della sessione (es. it-IT: "09/12/2026 06:44:00").
    # Va provata PRIMA la cultura corrente: con l'invariante (MM/dd) "09/12" diventerebbe 12 settembre.
    # Una data nel futuro vuol dire giorno e mese invertiti: si prova la cultura successiva.
    if ([string]::IsNullOrWhiteSpace($s)) { return $null }
    $limit = (Get-Date).ToUniversalTime().AddDays(1)
    # AM/PM = formato americano, qualunque sia la cultura locale
    $cultures = if ($s -match '\b(AM|PM)\b') { @([System.Globalization.CultureInfo]::GetCultureInfo('en-US')) } else { @([System.Globalization.CultureInfo]::CurrentCulture, $inv) }
    foreach ($c in $cultures) {
        $d = [datetime]::MinValue
        if ([datetime]::TryParse($s, $c, [System.Globalization.DateTimeStyles]::AssumeUniversal -bor [System.Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$d) -and $d -le $limit) { return $d }
    }
    return $null
}

function Get-MfaInfo {
    param([string]$Identity)
    $r = [ordered]@{ LastRun = $null; ArchivedLastRun = $null; Error = $null }
    try {
        $log = Export-MailboxDiagnosticLogs -Identity $Identity -ExtendedProperties -ErrorAction Stop
        $xml = [xml]$log.MailboxLog
        $props = $xml.Properties.MailboxTable.Property
        $r.LastRun = ConvertFrom-ElcDate (($props | Where-Object Name -eq 'ELCLastSuccessTimestamp').Value)
        $a = ($props | Where-Object Name -eq 'ElcLastRunArchivedFromRootItemCount').Value
        if ($r.LastRun -and $null -ne $a -and $a -ne '') { $r.ArchivedLastRun = [int]$a }
    } catch { $r.Error = $_.Exception.Message }
    return [pscustomobject]$r
}

function HtmlEnc { param($s) [System.Net.WebUtility]::HtmlEncode([string]$s) }

$sevRank = @{ 'OK' = 0; 'Info' = 1; 'Attenzione' = 2; 'Critico' = 3 }
#endregion

#region ---------- Connessione ----------
function Connect-Tenant {
    param([string]$T)
    $common = @{ ShowBanner = $false }
    if ($Device -and -not $AppId) { $common.Device = $true }
    if ($AppId -and $CertificateFilePath) {
        Connect-ExchangeOnline @common -AppId $AppId -CertificateFilePath $CertificateFilePath -CertificatePassword $CertificatePassword -Organization $T
    } elseif ($AppId) {
        Connect-ExchangeOnline @common -AppId $AppId -CertificateThumbprint $CertificateThumbprint -Organization $T
    } elseif ($UseGDAP -and $T) {
        Connect-ExchangeOnline @common -DelegatedOrganization $T
    } else {
        if ($T) { Write-Host "Accedi con un admin del tenant $T" -ForegroundColor Yellow }
        Connect-ExchangeOnline @common
    }
}
#endregion

#region ---------- Raccolta dati ----------
function Get-TenantMailboxReport {
    param([string]$TenantLabel)

    Write-Host "  Lettura configurazione tenant..." -ForegroundColor Gray
    $org = Get-OrganizationConfig
    $orgAutoExpand = [bool]$org.AutoExpandingArchiveEnabled
    $autoArchThreshold = $null
    if ($org.PSObject.Properties.Name -contains 'AutoArchivingThresholdPercentage') { $autoArchThreshold = $org.AutoArchivingThresholdPercentage }

    # Policy di conservazione MRM con TUTTI i loro tag.
    # Via REST i collegamenti ai tag possono arrivare come nome, GUID o percorso ".../NomeTag", e
    # AgeLimitForRetention come stringa "730.00:00:00": l'indice dei tag accetta tutte le forme.
    $rawTags = @(Get-RetentionPolicyTag -ErrorAction SilentlyContinue)
    $rawPolicies = @(Get-RetentionPolicy -ErrorAction SilentlyContinue)
    $tagIndex = @{}
    foreach ($t in $rawTags) {
        foreach ($k in @($t.Name, $t.Identity, $t.Guid, $t.DistinguishedName)) {
            $key = Get-NameKey $k
            if ($key) { $tagIndex[$key] = $t }
        }
    }
    $policies = @{}
    $defaultPolicy = $null
    foreach ($p in $rawPolicies) {
        $tagList = foreach ($l in @($p.RetentionPolicyTagLinks)) {
            $t = $tagIndex[(Get-NameKey $l)]
            if ($t) {
                [pscustomobject]@{
                    Name    = [string]$t.Name
                    Type    = [string]$t.Type
                    Action  = [string]$t.RetentionAction
                    Days    = Get-AgeDays $t.AgeLimitForRetention
                    # disattivato solo se Exchange lo dice esplicitamente: via REST il campo può arrivare vuoto
                    Enabled = ([string]$t.RetentionEnabled -ne 'False')
                    Found   = $true
                }
            } else {
                [pscustomobject]@{ Name = [string]$l; Type = ''; Action = ''; Days = $null; Enabled = $false; Found = $false }
            }
        }
        $tagList = @($tagList)
        $arch = @($tagList | Where-Object { $_.Found -and $_.Enabled -and $_.Action -eq 'MoveToArchive' })
        $obj = [pscustomobject]@{
            Name            = [string]$p.Name
            IsDefault       = ([string]$p.IsDefault -eq 'True')
            Tags            = $tagList
            DefaultArchive  = @($arch | Where-Object Type -eq 'All')       # automatico su tutta la casella
            PersonalArchive = @($arch | Where-Object Type -eq 'Personal')  # solo se l'utente lo applica
            Unresolved      = @($tagList | Where-Object { -not $_.Found })
        }
        $policies[$obj.Name] = $obj
        if ($obj.IsDefault) { $defaultPolicy = $obj }
    }

    Write-Host "  Lettura caselle..." -ForegroundColor Gray
    $props = 'ArchiveGuid','ArchiveStatus','ArchiveQuota','ArchiveWarningQuota','AutoExpandingArchiveEnabled',
             'RetentionPolicy','RetentionHoldEnabled','ElcProcessingDisabled','LitigationHoldEnabled',
             'ProhibitSendReceiveQuota','ProhibitSendQuota','RecoverableItemsQuota','UserPrincipalName',
             'PrimarySmtpAddress','DisplayName','RecipientTypeDetails','ExternalDirectoryObjectId'
    $mbxs = @(Get-EXOMailbox -ResultSize Unlimited -RecipientTypeDetails UserMailbox, SharedMailbox -Properties $props)

    $rows = New-Object System.Collections.Generic.List[object]
    $i = 0
    foreach ($m in $mbxs) {
        $i++
        Write-Progress -Activity "Tenant $TenantLabel" -Status $m.PrimarySmtpAddress -PercentComplete (($i / [math]::Max($mbxs.Count,1)) * 100)
        $id = if ($m.ExternalDirectoryObjectId) { $m.ExternalDirectoryObjectId } else { [string]$m.PrimarySmtpAddress }

        $st = $null; try { $st = Get-EXOMailboxStatistics -Identity $id -ErrorAction Stop } catch {}
        $prim = ConvertTo-Bytes $st.TotalItemSize
        $recov = ConvertTo-Bytes $st.TotalDeletedItemSize
        $qPrim = ConvertTo-Bytes $m.ProhibitSendReceiveQuota
        $qRecov = ConvertTo-Bytes $m.RecoverableItemsQuota
        $pctPrim = Get-Pct $prim $qPrim
        $pctRecov = Get-Pct $recov $qRecov

        $hasArchive = ($m.ArchiveGuid -and ([guid][string]$m.ArchiveGuid) -ne [guid]::Empty)
        $arch = $null; $archPct = $null; $qArch = $null; $archItems = $null
        if ($hasArchive) {
            try {
                $ast = Get-EXOMailboxStatistics -Identity $id -Archive -ErrorAction Stop
                $arch = (ConvertTo-Bytes $ast.TotalItemSize) + [int64](ConvertTo-Bytes $ast.TotalDeletedItemSize)
                $archItems = $ast.ItemCount
            } catch {}
            $qArch = ConvertTo-Bytes $m.ArchiveQuota
        }
        $autoExp = [bool]($m.AutoExpandingArchiveEnabled -or $orgAutoExpand)
        # Con l'auto-expanding la quota dell'archivio principale (100-110 GB) non è il limite vero:
        # Exchange aggiunge archivi ausiliari fino a 1,5 TB. La % si calcola su quel tetto.
        if ($hasArchive -and $autoExp) { $qArch = 1.5TB }
        if ($hasArchive) { $archPct = Get-Pct $arch $qArch }

        # Casella senza policy esplicita = vale la policy predefinita del tenant
        $polName = Get-NameKey $m.RetentionPolicy
        $pol = if ($polName) { $policies[$polName] } else { $defaultPolicy }
        $polLabel = if ($polName) { $polName } elseif ($defaultPolicy) { "$($defaultPolicy.Name) (predefinita, implicita)" } else { 'nessuna' }
        $defArchTags = if ($pol) { @($pol.DefaultArchive) } else { @() }
        $archRule = if ($defArchTags.Count) { 'archivio ' + (($defArchTags | ForEach-Object { if ($_.Days) { "dopo $($_.Days) gg" } else { 'mai' } }) -join ', ') }
                    elseif ($pol -and $pol.PersonalArchive.Count) { 'solo tag personali' }
                    elseif ($pol) { 'nessuna regola di archivio' } else { '' }

        $lic = $null
        if ($m.RecipientTypeDetails -eq 'SharedMailbox') { $lic = Get-ExchangeLicense -Mailbox $m -PrimaryQuota $qPrim }

        $mfa = $null
        if ($hasArchive -and -not $SkipMfaCheck) { $mfa = Get-MfaInfo -Identity $id }

        # ---- Valutazione ----
        $issues = New-Object System.Collections.Generic.List[object]
        function Add-Issue($sev, $msg) { $issues.Add([pscustomobject]@{ Sev = $sev; Msg = $msg }) }

        if ($null -ne $pctPrim) {
            if ($pctPrim -ge $CritPercent) { Add-Issue 'Critico' "Casella principale al $pctPrim%" }
            elseif ($pctPrim -ge $WarnPercent) { Add-Issue 'Attenzione' "Casella principale al $pctPrim%" }
        }
        if ($null -ne $pctRecov -and $pctRecov -ge $WarnPercent) { Add-Issue 'Attenzione' "Elementi ripristinabili al $pctRecov%" }

        if (-not $hasArchive) {
            if ($null -ne $pctPrim -and $pctPrim -ge $WarnPercent) { Add-Issue 'Critico' 'Archivio non attivo con casella quasi piena' }
            elseif ($null -ne $pctPrim -and $pctPrim -ge 50) { Add-Issue 'Info' 'Archivio non attivo' }
        } else {
            if ([string]$m.ElcProcessingDisabled -eq 'True') { Add-Issue 'Critico' 'Elaborazione MRM disattivata (ElcProcessingDisabled): l''archiviazione non gira' }
            if ([string]$m.RetentionHoldEnabled -eq 'True')  { Add-Issue 'Attenzione' 'Retention Hold attivo: archiviazione sospesa' }
            if ($pol -and $pol.Unresolved.Count) { Add-Issue 'Attenzione' "Policy «$($pol.Name)»: $($pol.Unresolved.Count) tag non letti, la regola di archivio potrebbe essere incompleta" }
            if (-not $defArchTags.Count)  { Add-Issue 'Info' "La policy «$polLabel» non sposta in archivio per anzianità (resta solo l'auto-archiving a soglia)" }
            elseif ($null -ne $pctPrim -and $pctPrim -ge $WarnPercent) { Add-Issue 'Info' 'Archivio attivo ma casella comunque piena: valutare una regola di archiviazione più breve' }
            if ($mfa -and -not $mfa.Error) {
                if (-not $mfa.LastRun) {
                    if ($prim -gt 10MB) { Add-Issue 'Attenzione' 'Archiviazione mai eseguita su questa casella' }
                } else {
                    $days = [int]((Get-Date).ToUniversalTime() - $mfa.LastRun).TotalDays
                    if ($days -gt $MfaMaxDays) { Add-Issue 'Attenzione' "Ultima elaborazione archivio $days giorni fa" }
                }
            }
            if ($null -ne $archPct) {
                if ($archPct -ge $CritPercent -and -not $autoExp) { Add-Issue 'Critico' "Archivio al $archPct% senza auto-expanding" }
                elseif ($archPct -ge $WarnPercent -and -not $autoExp) { Add-Issue 'Attenzione' "Archivio al $archPct% senza auto-expanding" }
                elseif ($archPct -ge $WarnPercent) { Add-Issue 'Critico' "Archivio auto-expanding al $archPct% del limite massimo di 1,5 TB" }
            }
        }
        # Condivise: senza licenza max 50 GB e niente archivio.
        # >50 GB richiede Exchange Plan 2; l'archivio richiede Plan 2 oppure Exchange Online Archiving.
        if ($lic -and ($hasArchive -or $prim -gt 50GB)) {
            $missing = @()
            if ($prim -gt 50GB -and -not $lic.Plan2) { $missing += 'oltre 50 GB serve Exchange Plan 2' }
            if ($hasArchive -and -not ($lic.Plan2 -or $lic.Archiving)) { $missing += 'l''archivio richiede Exchange Plan 2 o Exchange Online Archiving' }
            if ($missing.Count) { Add-Issue 'Critico' ("Condivisa senza licenza adeguata (rilevata: $($lic.Label)): " + ($missing -join '; ')) }
        }

        $status = 'OK'
        foreach ($x in $issues) { if ($sevRank[$x.Sev] -gt $sevRank[$status]) { $status = $x.Sev } }

        $rows.Add([pscustomobject]@{
            Stato               = $status
            Nome                = [string]$m.DisplayName
            Indirizzo           = [string]$m.PrimarySmtpAddress
            Tipo                = if ($m.RecipientTypeDetails -eq 'SharedMailbox') { 'Condivisa' } else { 'Utente' }
            Elementi            = $st.ItemCount
            Principale_Byte     = $prim
            Principale          = Format-Size $prim
            Quota               = if ($qPrim) { Format-Size $qPrim } else { 'Illimitata' }
            Principale_Pct      = $pctPrim
            Ripristinabili      = Format-Size $recov
            Ripristinabili_Pct  = $pctRecov
            Archivio_Attivo     = if ($hasArchive) { 'Sì' } else { 'No' }
            Archivio_Byte       = $arch
            Archivio            = Format-Size $arch
            Archivio_Pct        = $archPct
            Archivio_Elementi   = $archItems
            AutoExpanding       = if ($hasArchive) { if ($autoExp) { 'Sì' } else { 'No' } } else { '' }
            Licenza             = if ($lic) { $lic.Label } else { '' }
            Licenza_Capability  = if ($lic) { $lic.Raw } else { '' }
            Policy              = $polLabel
            Policy_Nome         = if ($pol) { $pol.Name } else { '' }
            Regola_Archivio     = $archRule
            Ultima_Elaborazione = if ($mfa -and $mfa.LastRun) { $mfa.LastRun.ToLocalTime().ToString('dd/MM/yyyy HH:mm') } elseif ($mfa -and $mfa.Error) { 'n/d' } elseif ($hasArchive -and -not $SkipMfaCheck) { 'mai' } else { '' }
            Archiviati_Ultimo_Ciclo = if ($mfa) { $mfa.ArchivedLastRun } else { $null }
            RetentionHold       = [bool]$m.RetentionHoldEnabled
            LitigationHold      = [bool]$m.LitigationHoldEnabled
            Note                = ($issues | ForEach-Object { $_.Msg }) -join ' | '
        })
    }
    Write-Progress -Activity "Tenant $TenantLabel" -Completed

    return [pscustomobject]@{
        Rows              = $rows
        OrgAutoExpand     = $orgAutoExpand
        AutoArchThreshold = $autoArchThreshold
        Policies          = $policies.Values
        RawPolicies       = $rawPolicies
        RawTags           = $rawTags
    }
}
#endregion

#region ---------- HTML ----------
$css = @'
:root{--ok:#1f8a4c;--info:#2f6fb3;--warn:#c77700;--crit:#c0392b;--bg:#f6f7f9;--fg:#1d232b;--mut:#66707c;--line:#e2e5ea}
*{box-sizing:border-box}body{font-family:"Segoe UI",Roboto,Arial,sans-serif;margin:0;background:var(--bg);color:var(--fg);font-size:13.5px}
.wrap{max-width:1300px;margin:0 auto;padding:28px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px}.sub{color:var(--mut);margin-bottom:20px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.card .v{font-size:22px;font-weight:600}.card .l{color:var(--mut);font-size:12px;margin-top:2px}
.card.crit .v{color:var(--crit)}.card.warn .v{color:var(--warn)}.card.ok .v{color:var(--ok)}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#eef0f3;font-weight:600;font-size:12px;color:#3b4450;position:sticky;top:0}
tr:last-child td{border-bottom:0}td.num{text-align:right;white-space:nowrap}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;color:#fff;white-space:nowrap}
.pill.OK{background:var(--ok)}.pill.Info{background:var(--info)}.pill.Attenzione{background:var(--warn)}.pill.Critico{background:var(--crit)}
.bar{position:relative;background:#e9ecf0;border-radius:4px;height:8px;width:90px;display:inline-block;vertical-align:middle;margin-right:6px}
.bar>i{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:var(--ok)}
.bar.w>i{background:var(--warn)}.bar.c>i{background:var(--crit)}
.note{color:#4a535e;font-size:12.5px}.mut{color:var(--mut)}
.kv td:first-child{width:320px;color:#3b4450}
.foot{color:var(--mut);font-size:12px;margin-top:26px;line-height:1.5}
@media print{body{background:#fff}.wrap{padding:0}th{position:static}}
'@

function Get-BarHtml { param($Pct)
    if ($null -eq $Pct) { return '<span class="mut">–</span>' }
    $cls = if ($Pct -ge $CritPercent) { 'c' } elseif ($Pct -ge $WarnPercent) { 'w' } else { '' }
    $w = [math]::Min([double]$Pct, 100)
    return ('<span class="bar {0}"><i style="width:{1}%"></i></span>{2}%' -f $cls, $w.ToString($inv), $Pct)
}

function New-TenantHtml {
    param($Data, [string]$Title, [string]$TenantId)
    $r = $Data.Rows
    $users = @($r | Where-Object Tipo -eq 'Utente').Count
    $shared = @($r | Where-Object Tipo -eq 'Condivisa').Count
    $crit = @($r | Where-Object Stato -eq 'Critico').Count
    $warn = @($r | Where-Object Stato -eq 'Attenzione').Count
    $totPrim = ($r | Measure-Object Principale_Byte -Sum).Sum
    $totArch = ($r | Measure-Object Archivio_Byte -Sum).Sum
    $withArch = @($r | Where-Object Archivio_Attivo -eq 'Sì').Count
    $okArch = @($r | Where-Object { $_.Archivio_Attivo -eq 'Sì' -and $_.Note -notmatch 'archiviazione|Elaborazione|Retention Hold|elaborazione' }).Count

    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append("<!DOCTYPE html><html lang='it'><head><meta charset='utf-8'><title>$(HtmlEnc $Title)</title><style>$css</style></head><body><div class='wrap'>")
    [void]$sb.Append("<h1>Report caselle di posta e archiviazione</h1><div class='sub'><b>$(HtmlEnc $Title)</b> &middot; tenant $(HtmlEnc $TenantId) &middot; generato il $(Get-Date -Format 'dd/MM/yyyy HH:mm')</div>")

    [void]$sb.Append("<div class='cards'>")
    [void]$sb.Append("<div class='card'><div class='v'>$users</div><div class='l'>Caselle utente</div></div>")
    [void]$sb.Append("<div class='card'><div class='v'>$shared</div><div class='l'>Caselle condivise</div></div>")
    [void]$sb.Append("<div class='card'><div class='v'>$(Format-Size $totPrim)</div><div class='l'>Spazio usato caselle principali</div></div>")
    [void]$sb.Append("<div class='card'><div class='v'>$(Format-Size $totArch)</div><div class='l'>Spazio usato archivi</div></div>")
    [void]$sb.Append("<div class='card ok'><div class='v'>$okArch / $withArch</div><div class='l'>Archivi elaborati regolarmente</div></div>")
    [void]$sb.Append("<div class='card $(if($crit){'crit'}else{'ok'})'><div class='v'>$crit</div><div class='l'>Caselle in stato critico</div></div>")
    [void]$sb.Append("<div class='card $(if($warn){'warn'}else{'ok'})'><div class='v'>$warn</div><div class='l'>Caselle da attenzionare</div></div>")
    [void]$sb.Append("</div>")

    # Configurazione tenant
    $thr = if ($null -eq $Data.AutoArchThreshold) { 'non disponibile' } elseif ($Data.AutoArchThreshold -ge 100) { 'disattivato (100%)' } else { "attivo, soglia $($Data.AutoArchThreshold)%" }
    [void]$sb.Append("<h2>Configurazione del tenant</h2><table class='kv'>")
    [void]$sb.Append("<tr><td>Archivio auto-expanding a livello di tenant</td><td>$(if($Data.OrgAutoExpand){'Attivo'}else{'Non attivo (può essere attivo sulle singole caselle)'})</td></tr>")
    [void]$sb.Append("<tr><td>Auto-archiving a soglia (sposta i messaggi più vecchi quando la casella supera la soglia)</td><td>$thr</td></tr>")
    [void]$sb.Append("</table>")

    # Tutte le policy di conservazione, con tutti i tag: prima quelle assegnate, poi le altre
    [void]$sb.Append("<h2>Policy di conservazione</h2><table class='kv'>")
    $polSorted = $Data.Policies | Sort-Object @{ E = { @($r | Where-Object Policy_Nome -eq $_.Name).Count }; Descending = $true }, @{ E = { [int]$_.IsDefault }; Descending = $true }, Name
    foreach ($p in $polSorted) {
        $usedBy = @($r | Where-Object Policy_Nome -eq $p.Name)
        $summary = if ($p.DefaultArchive.Count) { '<b>sposta in archivio ' + (($p.DefaultArchive | ForEach-Object { if ($_.Days) { "dopo $($_.Days) giorni" } else { 'mai' } }) -join ', ') + '</b>' }
                   else { '<b>nessuno spostamento automatico in archivio per anzianità</b>' }
        $who = if ($usedBy.Count) { "assegnata a $($usedBy.Count) $(if($usedBy.Count -eq 1){'casella'}else{'caselle'})" } else { '<span class="mut">non assegnata a nessuna casella</span>' }
        $tagsHtml = if ($p.Tags.Count) { '<ul style="margin:6px 0 0 18px;padding:0">' + (($p.Tags | Sort-Object @{ E = { if ($_.Type -eq 'All') { 0 } elseif ($_.Type -eq 'Personal') { 2 } else { 1 } } }, Type, Days | ForEach-Object { "<li>$(Format-Tag $_)</li>" }) -join '') + '</ul>' } else { '<div class="mut">nessun tag</div>' }
        [void]$sb.Append("<tr><td><b>$(HtmlEnc $p.Name)</b>$(if($p.IsDefault){'<br><span class=mut>predefinita del tenant</span>'})</td><td>$summary &middot; $who$tagsHtml</td></tr>")
    }
    if (-not @($Data.Policies).Count) { [void]$sb.Append("<tr><td colspan='2' class='mut'>Nessuna policy letta (permessi insufficienti?)</td></tr>") }
    [void]$sb.Append("</table>")

    # Dettaglio
    [void]$sb.Append("<h2>Dettaglio caselle</h2><table><thead><tr><th>Stato</th><th>Casella</th><th>Tipo</th><th>Principale</th><th>Occupazione</th><th>Archivio</th><th>Occ. archivio</th><th>Policy / regola archivio</th><th>Ultima elaborazione</th><th>Note</th></tr></thead><tbody>")
    $sorted = $r | Sort-Object @{ Expression = { $sevRank[$_.Stato] }; Descending = $true }, @{ Expression = { [double]$_.Principale_Pct }; Descending = $true }
    foreach ($x in $sorted) {
        $archCell = if ($x.Archivio_Attivo -eq 'Sì') { "$($x.Archivio)$(if($x.AutoExpanding -eq 'Sì'){' <span class=mut>(auto-exp.)</span>'})" } else { '<span class="mut">non attivo</span>' }
        $notes = if ($x.Note) { HtmlEnc $x.Note } else { '' }
        [void]$sb.Append("<tr><td><span class='pill $($x.Stato)'>$($x.Stato)</span></td>")
        [void]$sb.Append("<td><b>$(HtmlEnc $x.Nome)</b><br><span class='mut'>$(HtmlEnc $x.Indirizzo)</span></td><td>$($x.Tipo)$(if($x.Licenza){"<br><span class='mut'>$(HtmlEnc $x.Licenza)</span>"})</td>")
        [void]$sb.Append("<td class='num'>$($x.Principale)<br><span class='mut'>di $($x.Quota)</span></td><td class='num'>$(Get-BarHtml $x.Principale_Pct)</td>")
        [void]$sb.Append("<td class='num'>$archCell</td><td class='num'>$(Get-BarHtml $x.Archivio_Pct)</td>")
        [void]$sb.Append("<td>$(HtmlEnc $x.Policy)<br><span class='mut'>$(HtmlEnc $x.Regola_Archivio)</span></td><td>$(HtmlEnc $x.Ultima_Elaborazione)$(if($x.Archiviati_Ultimo_Ciclo){"<br><span class='mut'>$($x.Archiviati_Ultimo_Ciclo) elementi spostati</span>"})</td>")
        [void]$sb.Append("<td class='note'>$notes</td></tr>")
    }
    [void]$sb.Append("</tbody></table>")

    [void]$sb.Append(@"
<div class='foot'><b>Come leggere il report.</b> L'occupazione è calcolata sulla quota di invio/ricezione della casella; gli Elementi ripristinabili hanno una quota separata.
L'archiviazione è eseguita da Microsoft (Managed Folder Assistant) almeno una volta ogni 7 giorni: la colonna &laquo;Ultima elaborazione&raquo; indica l'ultimo passaggio completato
e quanti elementi ha spostato in archivio. Le caselle sotto i 10 MB non vengono elaborate. Per gli archivi auto-expanding l'occupazione è calcolata sul limite massimo di 1,5 TB.
Soglie usate: attenzione &ge; $WarnPercent%, critico &ge; $CritPercent%, elaborazione non avvenuta da oltre $MfaMaxDays giorni.</div>
"@)
    [void]$sb.Append("</div></body></html>")
    return $sb.ToString()
}
#endregion

#region ---------- Main ----------
$targets = @()
if ($TenantFile) {
    $targets = Import-Csv $TenantFile | ForEach-Object { [pscustomobject]@{ Tenant = $_.Tenant; ClientName = if ($_.ClientName) { $_.ClientName } else { $_.Tenant } } }
} elseif ($Tenant) {
    $targets = $Tenant | ForEach-Object { [pscustomobject]@{ Tenant = $_; ClientName = if ($ClientName -and $Tenant.Count -eq 1) { $ClientName } else { $_ } } }
} else {
    $targets = @([pscustomobject]@{ Tenant = $null; ClientName = $ClientName })
}

New-Item -ItemType Directory -Path $OutputFolder -Force | Out-Null
$summary = New-Object System.Collections.Generic.List[object]

foreach ($t in $targets) {
    $label = if ($t.ClientName) { $t.ClientName } elseif ($t.Tenant) { $t.Tenant } else { 'Tenant' }
    Write-Host "== $label ==" -ForegroundColor Cyan
    try {
        Connect-Tenant -T $t.Tenant
        $tenantId = if ($t.Tenant) { $t.Tenant } else { try { (Get-AcceptedDomain | Where-Object InitialDomain).DomainName } catch { '' } }
        if (-not $t.ClientName) { $label = $tenantId }
        $data = Get-TenantMailboxReport -TenantLabel $label

        $safe = ($label -replace '[^\w\-\. ]', '_').Trim()
        $data.Rows | Select-Object * -ExcludeProperty Principale_Byte, Archivio_Byte, Policy_Nome |
            Export-Csv (Join-Path $OutputFolder "$safe.csv") -NoTypeInformation -Encoding UTF8 -Delimiter ';'
        # Dati grezzi delle policy: servono a verificare che il report le legga correttamente
        [pscustomobject]@{
            RetentionPolicy    = @($data.RawPolicies | Select-Object Name, IsDefault, @{ N = 'RetentionPolicyTagLinks'; E = { @($_.RetentionPolicyTagLinks | ForEach-Object { [string]$_ }) } })
            RetentionPolicyTag = @($data.RawTags | Select-Object Name, Type, RetentionAction, RetentionEnabled, @{ N = 'AgeLimitForRetention'; E = { [string]$_.AgeLimitForRetention } }, Guid)
        } | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $OutputFolder "$safe.policy.json") -Encoding UTF8
        New-TenantHtml -Data $data -Title $label -TenantId $tenantId | Set-Content (Join-Path $OutputFolder "$safe.html") -Encoding UTF8

        $summary.Add([pscustomobject]@{
            Cliente = $label; File = "$safe.html"; Caselle = $data.Rows.Count
            Critico = @($data.Rows | Where-Object Stato -eq 'Critico').Count
            Attenzione = @($data.Rows | Where-Object Stato -eq 'Attenzione').Count
            Spazio = Format-Size (($data.Rows | Measure-Object Principale_Byte -Sum).Sum)
            Archivio = Format-Size (($data.Rows | Measure-Object Archivio_Byte -Sum).Sum)
            Errore = ''
        })
        Write-Host "  OK: $($data.Rows.Count) caselle" -ForegroundColor Green
    } catch {
        Write-Warning "  Errore su $label : $($_.Exception.Message)"
        $summary.Add([pscustomobject]@{ Cliente = $label; File = ''; Caselle = 0; Critico = 0; Attenzione = 0; Spazio = ''; Archivio = ''; Errore = $_.Exception.Message })
    } finally {
        if (-not $NoDisconnect) { try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch {} }
    }
}

# Riepilogo multi-cliente
$idx = New-Object System.Text.StringBuilder
[void]$idx.Append("<!DOCTYPE html><html lang='it'><head><meta charset='utf-8'><title>Riepilogo caselle clienti</title><style>$css</style></head><body><div class='wrap'>")
[void]$idx.Append("<h1>Riepilogo caselle e archiviazione</h1><div class='sub'>Generato il $(Get-Date -Format 'dd/MM/yyyy HH:mm') &middot; $($summary.Count) tenant</div>")
[void]$idx.Append("<table><thead><tr><th>Stato</th><th>Cliente</th><th>Caselle</th><th>Critiche</th><th>Attenzione</th><th>Spazio principale</th><th>Spazio archivi</th><th>Note</th></tr></thead><tbody>")
foreach ($s in ($summary | Sort-Object @{E = { if ($_.Errore) { 9 } else { $_.Critico * 100 + $_.Attenzione } }; Descending = $true })) {
    $st = if ($s.Errore) { 'Critico' } elseif ($s.Critico) { 'Critico' } elseif ($s.Attenzione) { 'Attenzione' } else { 'OK' }
    $name = if ($s.File) { "<a href='$(HtmlEnc $s.File)'>$(HtmlEnc $s.Cliente)</a>" } else { HtmlEnc $s.Cliente }
    [void]$idx.Append("<tr><td><span class='pill $st'>$st</span></td><td><b>$name</b></td><td class='num'>$($s.Caselle)</td><td class='num'>$($s.Critico)</td><td class='num'>$($s.Attenzione)</td><td class='num'>$($s.Spazio)</td><td class='num'>$($s.Archivio)</td><td class='note'>$(HtmlEnc $s.Errore)</td></tr>")
}
[void]$idx.Append("</tbody></table></div></body></html>")
$idx.ToString() | Set-Content (Join-Path $OutputFolder 'index.html') -Encoding UTF8

Write-Host "`nReport salvati in: $OutputFolder" -ForegroundColor Cyan
#endregion
