# Console di Gestione 365: una sessione Exchange Online interattiva per cliente.
#
# Input:  token Exchange sulla PRIMA RIGA DI STDIN (mai in argomenti o env), $env:EXO_UPN = admin del login.
#         Poi una richiesta JSON per riga:
#           {"id":1,"op":"analyze","text":"Get-Mailbox"}     → quali comandi contiene e se modificano
#           {"id":2,"op":"run","text":"Get-Mailbox"}          → esegue e restituisce l'output come testo
#           {"id":3,"op":"reconnect","token":"..."}           → nuovo token (quello vecchio scade dopo ~1 ora)
# Output: «@@ready {json}» dopo la connessione, poi una riga «@@r {json}» per richiesta (con lo stesso id).
#         Il resto di stdout va ignorato: il modulo Exchange può scrivere sull'host.
#
# La sola lettura NON è una barriera di sicurezza (l'utente è l'admin stesso): evita gli errori. Un comando
# conta come «modifica» se contiene un cmdlet con verbo non di lettura, un comando che non si risolve,
# un'invocazione dinamica (& $x) o la chiamata di un metodo statico .NET. «exit» è sempre rifiutato.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# la conferma la chiede l'app prima di inviare il comando; con -NonInteractive un prompt di PowerShell sarebbe un errore
$ConfirmPreference = 'None'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)

function __g365Send([string]$Tag, $Obj) {
    [Console]::Out.WriteLine("@@$Tag " + ($Obj | ConvertTo-Json -Depth 5 -Compress))
}

$__g365ReadVerbs = @{}
foreach ($v in 'Get', 'Test', 'Search', 'Find', 'Measure', 'Select', 'Where', 'Sort', 'Format', 'Group', 'Compare', 'Resolve', 'ConvertTo', 'ConvertFrom', 'Show', 'Trace', 'Read') { $__g365ReadVerbs[$v] = $true }
# Comandi di servizio sempre ammessi: non toccano il tenant (al più scrivono un file su questo computer)
$__g365ReadNames = @{}
foreach ($n in 'ForEach-Object', 'Out-String', 'Out-Null', 'Out-Host', 'Out-Default', 'Out-File', 'Export-Csv', 'Export-Clixml', 'Write-Output', 'Write-Host', 'Write-Warning', 'Write-Verbose', 'Write-Error', 'Clear-Host', 'Tee-Object', 'New-TimeSpan', 'New-Guid', 'Start-Sleep', 'Join-String', 'Join-Path', 'Split-Path', 'Add-Member') { $__g365ReadNames[$n] = $true }
# Gestiti dall'app: dalla console romperebbero la sessione
$__g365Blocked = @{ 'Connect-ExchangeOnline' = $true; 'Disconnect-ExchangeOnline' = $true }

function __g365Analyze([string]$Text) {
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { return [ordered]@{ ok = $false; error = $errors[0].Message; commands = @(); writes = @(); blocked = @() } }
    $commands = [System.Collections.Generic.List[string]]::new()
    $writes = [System.Collections.Generic.List[string]]::new()
    $blocked = [System.Collections.Generic.List[string]]::new()
    foreach ($c in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)) {
        $name = $c.GetCommandName()
        if (-not $name) { $writes.Add('(comando dinamico)'); continue }
        $alias = Get-Alias -Name $name -ErrorAction SilentlyContinue
        if ($alias) { $name = $alias.Definition }
        $commands.Add($name)
        if ($__g365Blocked.ContainsKey($name)) { $blocked.Add($name); continue }
        if ($__g365ReadNames.ContainsKey($name)) { continue }
        $verb = ($name -split '-', 2)[0]
        if ($name -notlike '*-*' -or -not $__g365ReadVerbs.ContainsKey($verb)) { $writes.Add($name) }
    }
    foreach ($m in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and $n.Static }, $true)) {
        $writes.Add('[' + $m.Expression.TypeName.Name + ']::' + $m.Member)
    }
    # exit è un'istruzione, non un comando: chiuderebbe il processo e con lui la sessione
    if ($ast.Find({ param($n) $n -is [System.Management.Automation.Language.ExitStatementAst] }, $true)) { $blocked.Add('exit') }
    return [ordered]@{ ok = $true; error = $null; commands = @($commands | Select-Object -Unique); writes = @($writes | Select-Object -Unique); blocked = @($blocked | Select-Object -Unique) }
}

$__g365Max = 200000
$__g365MaxRows = 2000

# Un valore come testo: elenchi uniti con la virgola, null vuoto, testi lunghi tagliati.
function __g365Str($v, [int]$Max = 400) {
    if ($null -eq $v) { return '' }
    if ($v -is [string]) { $t = $v }
    elseif ($v -is [System.Collections.IEnumerable] -and $v -isnot [System.Collections.IDictionary]) { $t = (@($v) | ForEach-Object { [string]$_ }) -join ', ' }
    else { $t = [string]$v }
    if ($t.Length -gt $Max) { $t = $t.Substring(0, $Max) + '…' }
    return $t
}

# Valori semplici (testo, numeri, date) e oggetti di formattazione (Format-Table/List) restano testo.
function __g365IsRecord($o) {
    if ($null -eq $o) { return $false }
    $b = if ($o -is [psobject]) { $o.PSObject.BaseObject } else { $o }
    if ($b -is [string] -or $b -is [ValueType] -or $b -is [System.Collections.IDictionary]) { return $false }
    if ($b.GetType().FullName -like 'Microsoft.PowerShell.Commands.Internal.Format.*') { return $false }
    return @($o.PSObject.Properties).Count -gt 0
}

# Le colonne che PowerShell mostrerebbe in tabella: la vista del tipo (file di formato), poi il
# DefaultDisplayPropertySet, altrimenti le prime proprietà. Name diventa DisplayName quando c'è
# (in Exchange Online Name è spesso un GUID); Database non dice nulla nel cloud.
function __g365Columns($o) {
    $props = @($o.PSObject.Properties.Name)
    $cols = @()
    foreach ($t in $o.PSTypeNames) {
        $fd = Get-FormatData -TypeName ($t -replace '^Deserialized\.', '') -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $fd) { continue }
        $view = $fd.FormatViewDefinition | Where-Object { $_.Control -is [System.Management.Automation.TableControl] } | Select-Object -First 1
        if ($view) {
            $cols = @($view.Control.Rows[0].Columns | Where-Object { $_.DisplayEntry.ValueType -eq 'Property' } | ForEach-Object { $_.DisplayEntry.Value })
            if ($cols.Count) { break }
        }
    }
    if (-not $cols.Count -and $o.PSStandardMembers.DefaultDisplayPropertySet) { $cols = @($o.PSStandardMembers.DefaultDisplayPropertySet.ReferencedPropertyNames) }
    if (-not $cols.Count) {
        $own = @($props | Where-Object { $_ -notin 'PSComputerName', 'RunspaceId', 'PSShowComputerName' })
        # Senza una vista (gli oggetti di Get-EXO*) le prime proprietà sono identificativi: se non ci stanno tutte,
        # davanti nome, indirizzo e tipo, e gli identificativi fuori. Non dopo Select-Object: lì colonne e ordine
        # li ha scelti chi ha scritto il comando.
        if ($own.Count -gt 8 -and $o.PSTypeNames[0] -notlike 'Selected.*') {
            $lead = @('DisplayName', 'Name' | Where-Object { $own -contains $_ } | Select-Object -First 1) + @('PrimarySmtpAddress', 'RecipientTypeDetails' | Where-Object { $own -contains $_ })
            $own = $lead + @($own | Where-Object { $_ -notin $lead -and $_ -notmatch 'Guid$|ObjectId$|^(Id|Identity|Name|DistinguishedName|OrganizationId|ExchangeVersion)$' })
        }
        $cols = @($own | Select-Object -First 8)
    }
    $cols = @($cols | ForEach-Object { if ($_ -eq 'Name' -and $props -contains 'DisplayName') { 'DisplayName' } else { $_ } } | Where-Object { $_ -ne 'Database' -and $props -contains $_ } | Select-Object -Unique)
    if (-not $cols.Count) { $cols = @($props | Select-Object -First 8) }
    return $cols
}

function __g365Run([string]$__g365Input, [int]$__g365Width = 160) {
    $__g365Errors = [System.Collections.Generic.List[string]]::new()
    $__g365Warnings = [System.Collections.Generic.List[string]]::new()
    $__g365Started = [DateTime]::UtcNow
    $__g365Text = ''
    $__g365Table = $null
    try {
        $ErrorActionPreference = 'Continue'
        $__g365Sb = [scriptblock]::Create($__g365Input)
        # break e continue fuori da un ciclo risalgono fino al primo ciclo di chi chiama (lo switch delle
        # richieste, che resterebbe senza risultato): questo ciclo di un solo giro li ferma qui
        $__g365Items = @(do { . $__g365Sb *>&1 } while ($false))
        $__g365Objs = [System.Collections.Generic.List[object]]::new()
        $__g365Host = [System.Collections.Generic.List[string]]::new()
        foreach ($i in $__g365Items) {
            if ($i -is [System.Management.Automation.ErrorRecord]) { $__g365Errors.Add($i.Exception.Message) }
            elseif ($i -is [System.Management.Automation.WarningRecord]) { $__g365Warnings.Add($i.Message) }
            elseif ($i -is [System.Management.Automation.InformationRecord]) { $__g365Host.Add([string]$i.MessageData) }
            elseif ($i -is [System.Management.Automation.VerboseRecord] -or $i -is [System.Management.Automation.DebugRecord]) { }
            elseif ($null -ne $i) { $__g365Objs.Add($i) }
        }
        # oggetti tutti dello stesso tipo → tabella vera nell'app; il resto resta testo
        # (si contano, non si guarda il valore: 0, $false e '' da soli varrebbero «nessuno»)
        $__g365AllRecords = $__g365Objs.Count -gt 0 -and @($__g365Objs | Where-Object { -not (__g365IsRecord $_) }).Count -eq 0
        # stesso tipo E stesse proprietà: due PSCustomObject diversi hanno lo stesso nome di tipo
        if ($__g365AllRecords -and @($__g365Objs | ForEach-Object { $_.PSTypeNames[0] + '|' + (@($_.PSObject.Properties.Name) -join ',') } | Select-Object -Unique).Count -eq 1) {
            $first = $__g365Objs[0]
            $cols = __g365Columns $first
            $rows = [System.Collections.Generic.List[object]]::new()
            foreach ($o in ($__g365Objs | Select-Object -First $__g365MaxRows)) {
                $rows.Add([string[]]@(foreach ($c in $cols) { __g365Str $o.$c }))
            }
            $__g365Table = [ordered]@{ columns = [string[]]$cols; rows = $rows; total = $__g365Objs.Count; props = $null }
            if ($__g365Objs.Count -eq 1) {
                # un oggetto solo: tutte le proprietà (l'app mostra prima quelle piene)
                $__g365Table.props = [System.Collections.Generic.List[object]]::new()
                foreach ($p in $first.PSObject.Properties) {
                    if ($p.Name -in 'PSComputerName', 'RunspaceId', 'PSShowComputerName') { continue }
                    try { $val = __g365Str $p.Value 2000 } catch { $val = '' }
                    $__g365Table.props.Add([string[]]@($p.Name, $val))
                }
            }
            if ($__g365Host.Count) { $__g365Text = ($__g365Host -join "`n") }
        } else {
            $all = @($__g365Host) + @($__g365Objs)
            if ($all.Count) { $__g365Text = ($all | Out-String -Width $__g365Width).TrimEnd() }
        }
    } catch {
        $__g365Errors.Add($_.Exception.Message)
    } finally {
        $ErrorActionPreference = 'Stop'
    }
    $__g365Cut = $__g365Text.Length -gt $__g365Max
    if ($__g365Cut) { $__g365Text = $__g365Text.Substring(0, $__g365Max) }
    return [ordered]@{
        ok        = ($__g365Errors.Count -eq 0)
        output    = $__g365Text
        table     = $__g365Table
        errors    = @($__g365Errors)
        warnings  = @($__g365Warnings)
        truncated = $__g365Cut
        ms        = [int]([DateTime]::UtcNow - $__g365Started).TotalMilliseconds
    }
}

try {
    $__g365Token = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($__g365Token)) { throw 'Token Exchange mancante su stdin' }
    if ([string]::IsNullOrWhiteSpace($env:EXO_UPN)) { throw 'EXO_UPN mancante' }
    Import-Module ExchangeOnlineManagement
    # con l'accesso partner (GDAP) EXO_ORG è il tenant del cliente: senza, l'UPN dell'account partner instrada la
    # sessione sui server del tenant partner, dove le letture passano e le scritture no (exchange.ts, ExoAccount)
    $__g365Target = if ($env:EXO_ORG) { @{ DelegatedOrganization = $env:EXO_ORG } } else { @{ UserPrincipalName = $env:EXO_UPN } }
    Connect-ExchangeOnline -AccessToken $__g365Token @__g365Target -ShowBanner:$false
    $__g365Token = $null
    __g365Send 'ready' ([ordered]@{ ok = $true; module = (Get-Module ExchangeOnlineManagement).Version.ToString() })
} catch {
    __g365Send 'ready' ([ordered]@{ ok = $false; error = $_.Exception.Message })
    exit 1
}

while ($true) {
    $__g365Line = [Console]::In.ReadLine()
    if ($null -eq $__g365Line) { break }
    if ([string]::IsNullOrWhiteSpace($__g365Line)) { continue }
    $__g365Req = $null
    # mai il risultato della richiesta precedente: se un comando salta l'assegnazione, la risposta è un errore
    $__g365Res = $null
    try {
        $__g365Req = $__g365Line | ConvertFrom-Json
        switch ($__g365Req.op) {
            'analyze' { $__g365Res = __g365Analyze ([string]$__g365Req.text) }
            # con il punto la funzione gira nell'ambito dello script: le variabili dell'utente ($m = Get-Mailbox)
            # restano per il comando dopo. Le variabili interne hanno tutte il prefisso __g365.
            'run' {
                $__g365W = [int]$__g365Req.width
                if ($__g365W -lt 60 -or $__g365W -gt 400) { $__g365W = 160 }
                $__g365Res = . __g365Run ([string]$__g365Req.text) $__g365W
            }
            'reconnect' {
                Connect-ExchangeOnline -AccessToken ([string]$__g365Req.token) @__g365Target -ShowBanner:$false
                $__g365Res = [ordered]@{ ok = $true }
            }
            default { $__g365Res = [ordered]@{ ok = $false; error = "Operazione sconosciuta: $($__g365Req.op)" } }
        }
    } catch {
        $__g365Res = [ordered]@{ ok = $false; error = $_.Exception.Message }
    }
    if ($null -eq $__g365Res) { $__g365Res = [ordered]@{ ok = $false; error = 'Il comando non ha restituito un risultato' } }
    $__g365Res['id'] = if ($__g365Req) { $__g365Req.id } else { $null }
    __g365Send 'r' $__g365Res
}
