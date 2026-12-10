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
# un'invocazione dinamica (& $x) o la chiamata di un metodo statico .NET.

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
# Comandi di servizio sempre ammessi (non toccano il tenant)
$__g365ReadNames = @{}
foreach ($n in 'ForEach-Object', 'Out-String', 'Out-Null', 'Write-Output', 'Write-Host', 'Clear-Host', 'Tee-Object') { $__g365ReadNames[$n] = $true }
# Gestiti dall'app: dalla console romperebbero la sessione
$__g365Blocked = @{ 'Connect-ExchangeOnline' = $true; 'Disconnect-ExchangeOnline' = $true; 'Exit' = $true }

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
    return [ordered]@{ ok = $true; error = $null; commands = @($commands | Select-Object -Unique); writes = @($writes | Select-Object -Unique); blocked = @($blocked | Select-Object -Unique) }
}

$__g365Max = 200000

function __g365Run([string]$__g365Input) {
    $__g365Errors = [System.Collections.Generic.List[string]]::new()
    $__g365Started = [DateTime]::UtcNow
    $__g365Text = ''
    try {
        $ErrorActionPreference = 'Continue'
        $__g365Sb = [scriptblock]::Create($__g365Input)
        $__g365Items = @(. $__g365Sb *>&1)
        $__g365Plain = [System.Collections.Generic.List[object]]::new()
        foreach ($i in $__g365Items) {
            if ($i -is [System.Management.Automation.ErrorRecord]) { $__g365Errors.Add($i.Exception.Message) }
            elseif ($i -is [System.Management.Automation.WarningRecord]) { $__g365Plain.Add('AVVISO: ' + $i.Message) }
            elseif ($i -is [System.Management.Automation.InformationRecord]) { $__g365Plain.Add([string]$i.MessageData) }
            elseif ($i -is [System.Management.Automation.VerboseRecord] -or $i -is [System.Management.Automation.DebugRecord]) { }
            else { $__g365Plain.Add($i) }
        }
        if ($__g365Plain.Count) { $__g365Text = ($__g365Plain | Out-String -Width 160).TrimEnd() }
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
        errors    = @($__g365Errors)
        truncated = $__g365Cut
        ms        = [int]([DateTime]::UtcNow - $__g365Started).TotalMilliseconds
    }
}

try {
    $__g365Token = [Console]::In.ReadLine()
    if ([string]::IsNullOrWhiteSpace($__g365Token)) { throw 'Token Exchange mancante su stdin' }
    if ([string]::IsNullOrWhiteSpace($env:EXO_UPN)) { throw 'EXO_UPN mancante' }
    Import-Module ExchangeOnlineManagement
    Connect-ExchangeOnline -AccessToken $__g365Token -UserPrincipalName $env:EXO_UPN -ShowBanner:$false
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
    try {
        $__g365Req = $__g365Line | ConvertFrom-Json
        switch ($__g365Req.op) {
            'analyze' { $__g365Res = __g365Analyze ([string]$__g365Req.text) }
            # con il punto la funzione gira nell'ambito dello script: le variabili dell'utente ($m = Get-Mailbox)
            # restano per il comando dopo. Le variabili interne hanno tutte il prefisso __g365.
            'run' { $__g365Res = . __g365Run ([string]$__g365Req.text) }
            'reconnect' {
                Connect-ExchangeOnline -AccessToken ([string]$__g365Req.token) -UserPrincipalName $env:EXO_UPN -ShowBanner:$false
                $__g365Res = [ordered]@{ ok = $true }
            }
            default { $__g365Res = [ordered]@{ ok = $false; error = "Operazione sconosciuta: $($__g365Req.op)" } }
        }
    } catch {
        $__g365Res = [ordered]@{ ok = $false; error = $_.Exception.Message }
    }
    $__g365Res['id'] = if ($__g365Req) { $__g365Req.id } else { $null }
    __g365Send 'r' $__g365Res
}
