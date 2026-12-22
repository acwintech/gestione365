// Azioni guidate della console (Fase 6): ogni azione è un piccolo modulo che produce il comando
// PowerShell esatto, mostrato in anteprima prima di eseguirlo. Solo Exchange Online.
// TypeScript puro: niente Electron.

export type ActionGroup = 'archiviazione' | 'caselle' | 'permessi' | 'tenant' | 'diagnosi';

export const ACTION_GROUPS: { key: ActionGroup; title: string }[] = [
  { key: 'archiviazione', title: 'Archiviazione' },
  { key: 'caselle', title: 'Caselle' },
  { key: 'permessi', title: 'Permessi' },
  { key: 'tenant', title: 'Tenant' },
  { key: 'diagnosi', title: 'Diagnosi (sola lettura)' },
];

export interface ActionParam {
  key: string;
  label: string;
  /** mailbox/recipient: una casella del cliente (elenco dall'ultimo aggiornamento, o scritta a mano). */
  kind: 'mailbox' | 'recipient' | 'text' | 'longtext' | 'select' | 'number' | 'domain' | 'policy' | 'bool';
  options?: { value: string; label: string }[];
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: string;
  min?: number;
  max?: number;
}

export interface ActionDef {
  id: string;
  group: ActionGroup;
  title: string;
  description: string;
  params: ActionParam[];
  /** Modifica il tenant (serve la modalità modifica e una conferma). */
  writes: boolean;
  /** Avvertenza in evidenza prima di eseguire. */
  warning?: string;
  /** Quale aggiornamento rilegge il risultato. */
  refresh?: 'mailboxes' | 'tenant';
  build: (p: Record<string, string>) => string;
}

/**
 * Stringa PowerShell tra apici singoli. PowerShell considera apici anche ‘ ’ ‚ ‛: vanno raddoppiati
 * tutti, altrimenti un nome con l'apostrofo tipografico chiude la stringa.
 */
export const psq = (s: string) => `'${String(s).replace(/['‘’‚‛]/g, (c) => c + c)}'`;
const bool = (v: string | undefined) => (v === 'true' ? '$true' : '$false');
/** Il messaggio di assenza è HTML: gli a capo vanno scritti come <br>, e < > & non devono diventare tag. */
const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');

const mailbox = (label = 'Casella'): ActionParam => ({ key: 'mailbox', label, kind: 'mailbox', required: true, placeholder: 'nome@dominio.it' });
const user = (label = 'Utente'): ActionParam => ({ key: 'user', label, kind: 'recipient', required: true, placeholder: 'nome@dominio.it' });

export const ACTIONS: ActionDef[] = [
  // ───────── Archiviazione ─────────
  {
    id: 'enable-archive',
    group: 'archiviazione',
    title: 'Attiva l’archivio',
    description: 'Crea la casella di archivio online. Con la policy di conservazione predefinita la posta più vecchia inizia a spostarsi al prossimo passaggio dell’archiviazione.',
    params: [mailbox()],
    writes: true,
    refresh: 'mailboxes',
    build: (p) => `Enable-Mailbox -Identity ${psq(p.mailbox)} -Archive`,
  },
  {
    id: 'enable-autoexpanding',
    group: 'archiviazione',
    title: 'Attiva l’archivio auto-expanding',
    description: 'L’archivio cresce oltre i 100 GB, fino a 1,5 TB. Richiede Exchange Online Plan 2 o Exchange Online Archiving.',
    params: [mailbox()],
    writes: true,
    warning: 'Non si può disattivare: una volta attivo resta attivo.',
    refresh: 'mailboxes',
    build: (p) => `Enable-Mailbox -Identity ${psq(p.mailbox)} -AutoExpandingArchive`,
  },
  {
    id: 'set-retention-policy',
    group: 'archiviazione',
    title: 'Assegna una policy di conservazione',
    description: 'Decide dopo quanto la posta va in archivio (o viene eliminata). La nuova policy vale dal prossimo passaggio dell’archiviazione.',
    params: [mailbox(), { key: 'policy', label: 'Policy', kind: 'policy', required: true }],
    writes: true,
    warning: 'Se la policy ha tag che eliminano (DeleteAndAllowRecovery, PermanentlyDelete), al prossimo passaggio la posta più vecchia del limite viene eliminata. Controlla prima i tag con «Policy di conservazione e tag».',
    refresh: 'mailboxes',
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -RetentionPolicy ${psq(p.policy)}`,
  },
  {
    id: 'start-mfa',
    group: 'archiviazione',
    title: 'Avvia ora l’archiviazione',
    description: 'Chiede a Exchange di elaborare subito la casella (Managed Folder Assistant) invece di aspettare il passaggio settimanale. Il risultato si vede dopo qualche ora.',
    params: [mailbox()],
    writes: true,
    refresh: 'mailboxes',
    build: (p) => `Start-ManagedFolderAssistant -Identity ${psq(p.mailbox)}`,
  },
  {
    id: 'enable-elc',
    group: 'archiviazione',
    title: 'Riattiva l’elaborazione della casella',
    description: 'Toglie il blocco dell’archiviazione (ElcProcessingDisabled) messo sulla singola casella.',
    params: [mailbox()],
    writes: true,
    warning: 'Al prossimo passaggio la policy si applica a tutto l’arretrato in una volta: la posta oltre i limiti va in archivio o viene eliminata. Se il blocco era voluto (causa legale, casella da conservare), lascialo.',
    refresh: 'mailboxes',
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -ElcProcessingDisabled $false`,
  },
  {
    id: 'disable-retention-hold',
    group: 'archiviazione',
    title: 'Togli la sospensione della conservazione',
    description: 'Con la sospensione attiva (RetentionHoldEnabled) le policy di conservazione non spostano né eliminano nulla.',
    params: [mailbox()],
    writes: true,
    warning: 'La sospensione di solito è messa apposta (assenza lunga, contenzioso). Tolta, al prossimo passaggio la policy sposta o elimina tutta la posta che nel frattempo ha superato i limiti.',
    refresh: 'mailboxes',
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -RetentionHoldEnabled $false`,
  },
  {
    id: 'auto-archiving-threshold',
    group: 'archiviazione',
    title: 'Soglia dell’auto-archiving',
    description: 'Quando la casella supera questa percentuale della quota, Exchange sposta in archivio i messaggi più vecchi. 100 = disattivato.',
    params: [{ key: 'pct', label: 'Soglia (%)', kind: 'number', required: true, min: 80, max: 100, default: '90' }],
    writes: true,
    refresh: 'tenant',
    build: (p) => `Set-OrganizationConfig -AutoArchivingThresholdPercentage ${Math.round(Number(p.pct))}`,
  },

  // ───────── Caselle ─────────
  {
    id: 'convert-shared',
    group: 'caselle',
    title: 'Converti in casella condivisa',
    description: 'Una condivisa non ha bisogno di licenza fino a 50 GB e senza archivio. Dopo la conversione la licenza si può togliere dal portale.',
    params: [mailbox()],
    writes: true,
    warning: 'Sopra i 50 GB, o con l’archivio attivo, la condivisa ha ancora bisogno di una licenza.',
    refresh: 'mailboxes',
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -Type Shared`,
  },
  {
    id: 'convert-regular',
    group: 'caselle',
    title: 'Converti in casella utente',
    description: 'Da condivisa a casella personale: serve poi una licenza Exchange per l’utente.',
    params: [mailbox()],
    writes: true,
    refresh: 'mailboxes',
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -Type Regular`,
  },
  {
    id: 'remove-forwarding',
    group: 'caselle',
    title: 'Togli l’inoltro automatico',
    description: 'Elimina l’inoltro impostato sulla casella (verso indirizzi interni o esterni). Le regole di posta dell’utente restano: si vedono con «Regole di posta di una casella».',
    params: [mailbox()],
    writes: true,
    refresh: 'mailboxes',
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -ForwardingSmtpAddress $null -ForwardingAddress $null -DeliverToMailboxAndForward $false`,
  },
  {
    id: 'auto-reply-on',
    group: 'caselle',
    title: 'Attiva la risposta automatica',
    description: 'Il messaggio di assenza, uguale per mittenti interni ed esterni.',
    params: [mailbox(), { key: 'message', label: 'Messaggio', kind: 'longtext', required: true, placeholder: 'Sono assente fino al…' }],
    writes: true,
    build: (p) => {
      const message = psq(html(p.message));
      return `Set-MailboxAutoReplyConfiguration -Identity ${psq(p.mailbox)} -AutoReplyState Enabled -InternalMessage ${message} -ExternalMessage ${message} -ExternalAudience All`;
    },
  },
  {
    id: 'auto-reply-off',
    group: 'caselle',
    title: 'Disattiva la risposta automatica',
    description: 'Spegne il messaggio di assenza.',
    params: [mailbox()],
    writes: true,
    build: (p) => `Set-MailboxAutoReplyConfiguration -Identity ${psq(p.mailbox)} -AutoReplyState Disabled`,
  },
  {
    id: 'hide-from-gal',
    group: 'caselle',
    title: 'Nascondi dalla rubrica',
    description: 'La casella non compare più nella rubrica dell’organizzazione (utile per le caselle tecniche o di ex dipendenti).',
    params: [mailbox(), { key: 'hidden', label: 'Nascosta', kind: 'bool', default: 'true' }],
    writes: true,
    build: (p) => `Set-Mailbox -Identity ${psq(p.mailbox)} -HiddenFromAddressListsEnabled ${bool(p.hidden)}`,
  },

  // ───────── Permessi ─────────
  {
    id: 'grant-full-access',
    group: 'permessi',
    title: 'Dai accesso completo',
    description: 'L’utente può aprire e leggere la casella. Con la mappatura automatica compare da sola in Outlook.',
    params: [mailbox(), user('A chi'), { key: 'automap', label: 'Mappatura automatica in Outlook', kind: 'bool', default: 'true' }],
    writes: true,
    build: (p) => `Add-MailboxPermission -Identity ${psq(p.mailbox)} -User ${psq(p.user)} -AccessRights FullAccess -InheritanceType All -AutoMapping ${bool(p.automap)}`,
  },
  {
    id: 'revoke-full-access',
    group: 'permessi',
    title: 'Togli l’accesso completo',
    description: 'L’utente non può più aprire la casella.',
    params: [mailbox(), user('A chi')],
    writes: true,
    build: (p) => `Remove-MailboxPermission -Identity ${psq(p.mailbox)} -User ${psq(p.user)} -AccessRights FullAccess -InheritanceType All -Confirm:$false`,
  },
  {
    id: 'grant-send-as',
    group: 'permessi',
    title: 'Dai «Invia come»',
    description: 'L’utente può spedire con l’indirizzo della casella come mittente.',
    params: [mailbox(), user('A chi')],
    writes: true,
    build: (p) => `Add-RecipientPermission -Identity ${psq(p.mailbox)} -Trustee ${psq(p.user)} -AccessRights SendAs -Confirm:$false`,
  },
  {
    id: 'revoke-send-as',
    group: 'permessi',
    title: 'Togli «Invia come»',
    description: 'L’utente non può più spedire a nome della casella.',
    params: [mailbox(), user('A chi')],
    writes: true,
    build: (p) => `Remove-RecipientPermission -Identity ${psq(p.mailbox)} -Trustee ${psq(p.user)} -AccessRights SendAs -Confirm:$false`,
  },
  {
    id: 'calendar-permission',
    group: 'permessi',
    title: 'Permessi sul calendario',
    description: 'Condivide il calendario della casella. Il nome della cartella cambia con la lingua («Calendario», «Calendar»): il comando la trova da solo.',
    params: [
      mailbox('Calendario di'),
      user('A chi'),
      {
        key: 'rights',
        label: 'Permesso',
        kind: 'select',
        required: true,
        default: 'Reviewer',
        options: [
          { value: 'AvailabilityOnly', label: 'Solo disponibilità' },
          { value: 'LimitedDetails', label: 'Disponibilità, oggetto e luogo' },
          { value: 'Reviewer', label: 'Lettura' },
          { value: 'Editor', label: 'Modifica' },
        ],
      },
    ],
    writes: true,
    // variabili col prefisso g365: quelle dell'utente restano tra un comando e l'altro, e $id o $cal potrebbero essere sue
    build: (p) =>
      [
        `$g365Cal = (Get-EXOMailboxFolderStatistics -Identity ${psq(p.mailbox)} -FolderScope Calendar | Where-Object FolderType -eq 'Calendar' | Select-Object -First 1).FolderPath`,
        `if (-not $g365Cal) { throw 'Calendario non trovato in questa casella' }`,
        `$g365CalId = ${psq(p.mailbox)} + ':' + ($g365Cal -replace '/', '\\')`,
        `if (Get-MailboxFolderPermission -Identity $g365CalId -User ${psq(p.user)} -ErrorAction SilentlyContinue) { Set-MailboxFolderPermission -Identity $g365CalId -User ${psq(p.user)} -AccessRights ${p.rights} } else { Add-MailboxFolderPermission -Identity $g365CalId -User ${psq(p.user)} -AccessRights ${p.rights} }`,
      ].join('\n'),
  },

  // ───────── Tenant ─────────
  {
    id: 'disable-smtp-auth',
    group: 'tenant',
    title: 'Disattiva SMTP AUTH',
    description: 'Blocca l’invio con nome utente e password via SMTP per tutto il tenant: è uno dei modi più usati per spedire spam da un account rubato.',
    params: [],
    writes: true,
    warning: 'Stampanti, scanner o gestionali che spediscono via smtp.office365.com con password smettono di funzionare: si può riattivare sulla singola casella che ne ha bisogno.',
    refresh: 'tenant',
    build: () => 'Set-TransportConfig -SmtpClientAuthenticationDisabled $true',
  },
  {
    id: 'block-auto-forward',
    group: 'tenant',
    title: 'Blocca l’inoltro automatico verso l’esterno',
    description: 'Nella policy antispam in uscita predefinita: niente più inoltri automatici a indirizzi fuori dall’organizzazione.',
    params: [],
    writes: true,
    warning: 'Gli inoltri esterni voluti (es. verso il commercialista) smettono di funzionare.',
    refresh: 'tenant',
    build: () => "Set-HostedOutboundSpamFilterPolicy -Identity 'Default' -AutoForwardingMode Off",
  },
  {
    id: 'enable-audit',
    group: 'tenant',
    title: 'Attiva l’audit log unificato',
    description: 'Registra chi fa cosa nel tenant: senza, dopo un incidente non si ricostruisce nulla. I primi eventi compaiono dopo qualche ora.',
    params: [],
    writes: true,
    refresh: 'tenant',
    build: () => 'Set-AdminAuditLogConfig -UnifiedAuditLogIngestionEnabled $true',
  },
  {
    id: 'enable-dkim',
    group: 'tenant',
    title: 'Attiva la firma DKIM',
    description: 'Firma la posta del dominio. Prima vanno pubblicati nel DNS i due CNAME selector1 e selector2 indicati da Microsoft.',
    params: [{ key: 'domain', label: 'Dominio', kind: 'domain', required: true }],
    writes: true,
    warning: 'Se i CNAME non sono ancora nel DNS, Exchange rifiuta il comando: nessun danno, va solo ripetuto dopo.',
    refresh: 'tenant',
    build: (p) =>
      `if (Get-DkimSigningConfig -Identity ${psq(p.domain)} -ErrorAction SilentlyContinue) { Set-DkimSigningConfig -Identity ${psq(p.domain)} -Enabled $true } else { New-DkimSigningConfig -DomainName ${psq(p.domain)} -Enabled $true }`,
  },

  // ───────── Diagnosi ─────────
  {
    id: 'who-has-access',
    group: 'diagnosi',
    title: 'Chi ha accesso a una casella',
    description: 'Accesso completo e «Invia come», senza gli account di sistema.',
    params: [mailbox()],
    writes: false,
    build: (p) =>
      [
        `Get-EXOMailboxPermission -Identity ${psq(p.mailbox)} | Where-Object { $_.User -notlike 'NT AUTHORITY*' -and $_.User -notlike 'S-1-5-*' } | Format-Table User, AccessRights -AutoSize`,
        `Get-EXORecipientPermission -Identity ${psq(p.mailbox)} | Where-Object { $_.Trustee -notlike 'NT AUTHORITY*' } | Format-Table Trustee, AccessRights -AutoSize`,
      ].join('\n'),
  },
  {
    id: 'inbox-rules',
    group: 'diagnosi',
    title: 'Regole di posta di una casella',
    description: 'Le regole create dall’utente, con inoltri e cancellazioni: il primo posto dove guardare se una casella è stata compromessa.',
    params: [mailbox()],
    writes: false,
    build: (p) => `Get-InboxRule -Mailbox ${psq(p.mailbox)} | Select-Object Name, Enabled, ForwardTo, ForwardAsAttachmentTo, RedirectTo, DeleteMessage, MoveToFolder`,
  },
  {
    id: 'message-trace',
    group: 'diagnosi',
    title: 'Traccia di un messaggio',
    description: 'Dove è finito un messaggio negli ultimi giorni (massimo 10). Serve almeno il mittente o il destinatario.',
    params: [
      { key: 'sender', label: 'Mittente', kind: 'text', placeholder: 'mittente@dominio.it' },
      { key: 'recipient', label: 'Destinatario', kind: 'text', placeholder: 'destinatario@dominio.it' },
      { key: 'days', label: 'Ultimi giorni', kind: 'number', min: 1, max: 10, default: '2', required: true },
    ],
    writes: false,
    build: (p) => {
      const days = Math.min(10, Math.max(1, Math.round(Number(p.days) || 2)));
      const filters = [p.sender?.trim() && `-SenderAddress ${psq(p.sender.trim())}`, p.recipient?.trim() && `-RecipientAddress ${psq(p.recipient.trim())}`].filter(Boolean).join(' ');
      return `Get-MessageTraceV2 -StartDate (Get-Date).AddDays(-${days}) -EndDate (Get-Date) ${filters} | Select-Object Received, SenderAddress, RecipientAddress, Subject, Status`;
    },
  },
  {
    id: 'mailbox-size',
    group: 'diagnosi',
    title: 'Spazio di una casella',
    description: 'Dimensione, elementi e ultimo accesso di casella principale e archivio.',
    params: [mailbox()],
    writes: false,
    build: (p) =>
      [
        // stesse colonne per principale e archivio: escono come un'unica tabella di due righe
        `Get-EXOMailboxStatistics -Identity ${psq(p.mailbox)} -Properties LastLogonTime | Select-Object @{ N = 'Casella'; E = { 'principale' } }, DisplayName, TotalItemSize, ItemCount, TotalDeletedItemSize, LastLogonTime`,
        `Get-EXOMailboxStatistics -Identity ${psq(p.mailbox)} -Archive -Properties LastLogonTime -ErrorAction SilentlyContinue | Select-Object @{ N = 'Casella'; E = { 'archivio' } }, DisplayName, TotalItemSize, ItemCount, TotalDeletedItemSize, LastLogonTime`,
      ].join('\n'),
  },
  {
    id: 'retention-policies',
    group: 'diagnosi',
    title: 'Policy di conservazione e tag',
    description: 'I tag di conservazione con azione e giorni, e le policy che li usano.',
    params: [],
    writes: false,
    // una tabella sola: con Format-Table su una finestra stretta le colonne in fondo sparivano o andavano a capo per lettera
    build: () =>
      [
        '$pol = Get-RetentionPolicy',
        "Get-RetentionPolicyTag | Select-Object Name, Type, RetentionAction, AgeLimitForRetention, RetentionEnabled, @{ N = 'Policy'; E = { $tag = $_.Name; @($pol | Where-Object { @($_.RetentionPolicyTagLinks | ForEach-Object { [string]$_ }) -contains $tag } | ForEach-Object { $_.Name }) -join ', ' } }",
      ].join('\n'),
  },
];

export const actionById = (id: string) => ACTIONS.find((a) => a.id === id);

/** Il comando dell'azione con i parametri ripuliti dagli spazi attorno (un indirizzo incollato con uno spazio non si risolve). */
export function buildCommand(a: ActionDef, p: Record<string, string>): string {
  return a.build(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.trim()])));
}

/** I parametri obbligatori mancanti, per nome; vuoto = si può costruire il comando. */
export function missingParams(a: ActionDef, p: Record<string, string>): string[] {
  const missing = a.params.filter((x) => x.required && !String(p[x.key] ?? '').trim()).map((x) => x.label);
  if (a.id === 'message-trace' && !p.sender?.trim() && !p.recipient?.trim()) missing.push('Mittente o destinatario');
  for (const x of a.params) {
    if (x.kind !== 'number' || !String(p[x.key] ?? '').trim()) continue;
    const n = Number(p[x.key]);
    if (!Number.isFinite(n) || (x.min != null && n < x.min) || (x.max != null && n > x.max)) missing.push(`${x.label} (tra ${x.min} e ${x.max})`);
  }
  for (const x of a.params) if (x.kind === 'select' && p[x.key] && x.options && !x.options.some((o) => o.value === p[x.key])) missing.push(x.label);
  return missing;
}

/** Valori iniziali: i predefiniti delle azioni più quelli passati (es. dal pulsante «Sistema»). */
export function initialParams(a: ActionDef, given: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const x of a.params) out[x.key] = given[x.key] ?? x.default ?? (x.kind === 'bool' ? 'false' : '');
  return out;
}
