import { describe, expect, it } from 'vitest';
import { aliasFrom, generatePassword, isAccount, missingScopes, tokenForTenant, tokenScopes, validAlias, validEmail } from './admins';

const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;

describe('isAccount', () => {
  it('riconosce il membro con lo stesso UPN', () => {
    expect(isAccount({ upn: 'Admin@Cliente.it' }, 'admin@cliente.it')).toBe(true);
  });
  it('riconosce l’ospite invitato con quell’email', () => {
    expect(isAccount({ upn: 'mario.rossi_ditta.it#EXT#@cliente.onmicrosoft.com' }, ' Mario.Rossi@ditta.it ')).toBe(true);
  });
  it('non confonde indirizzi simili', () => {
    expect(isAccount({ upn: 'xmario.rossi_ditta.it#EXT#@cliente.onmicrosoft.com' }, 'mario.rossi@ditta.it')).toBe(false);
    expect(isAccount({ upn: 'mario.rossi_ditta.it.evil#EXT#@cliente.onmicrosoft.com' }, 'mario.rossi@ditta.it')).toBe(false);
    expect(isAccount({ upn: 'a@b.it' }, '')).toBe(false);
  });
});

describe('scope del token', () => {
  it('legge scp', () => {
    expect(tokenScopes(jwt({ scp: 'User.Read.All User.Invite.All' }))).toEqual(['User.Read.All', 'User.Invite.All']);
    expect(tokenScopes('opaco')).toBeNull();
    // GDAP: il token del tenant di casa al posto di quello del cliente va riconosciuto
    expect(tokenForTenant(jwt({ tid: 'AAA' }), 'aaa')).toBe(true);
    expect(tokenForTenant(jwt({ tid: 'csp' }), 'cliente')).toBe(false);
    expect(tokenForTenant('opaco', 'cliente')).toBe(true);
  });
  it('dice cosa manca, per ogni scrittura', () => {
    expect(missingScopes(jwt({ scp: 'User.Read.All' }), 'invite')).toEqual(['User.Invite.All', 'RoleManagement.ReadWrite.Directory']);
    expect(missingScopes(jwt({ scp: 'user.invite.all RoleManagement.ReadWrite.Directory' }), 'invite')).toEqual([]);
    expect(missingScopes(jwt({ scp: 'Directory.ReadWrite.All' }), 'invite')).toEqual(['RoleManagement.ReadWrite.Directory']);
    // casella nuova e utente che se ne va: basta User.ReadWrite.All, già nella registrazione dell'app
    expect(missingScopes(jwt({ scp: 'User.ReadWrite.All' }), 'createUser')).toEqual([]);
    expect(missingScopes(jwt({ scp: 'User.Read.All' }), 'removeUser')).toEqual(['User.ReadWrite.All']);
    expect(missingScopes(jwt({ scp: 'User.Invite.All RoleManagement.ReadWrite.Directory' }), 'createAdmin')).toEqual(['User.ReadWrite.All']);
    expect(missingScopes(jwt({ scp: 'LicenseAssignment.ReadWrite.All' }), 'licenses')).toEqual([]);
    expect(missingScopes(jwt({ scp: 'User.Read.All' }), 'licenses')).toEqual(['LicenseAssignment.ReadWrite.All']);
  });
  it('token illeggibile: non blocca, decide Graph', () => {
    expect(missingScopes('opaco', 'licenses')).toEqual([]);
  });
});

describe('validEmail', () => {
  it('accetta un indirizzo e rifiuta il resto', () => {
    expect(validEmail('a.b@ditta.it')).toBe(true);
    expect(validEmail('a.b@ditta')).toBe(false);
    expect(validEmail('a b@ditta.it')).toBe(false);
  });
});

describe('validAlias', () => {
  it('accetta nomi utente normali e rifiuta il resto', () => {
    expect(validAlias('supporto.it')).toBe(true);
    expect(validAlias('wintech_admin-2')).toBe(true);
    expect(validAlias('.supporto')).toBe(false);
    expect(validAlias('supporto.')).toBe(false);
    expect(validAlias('a@b')).toBe(false);
    expect(validAlias('con spazio')).toBe(false);
  });
});

describe('generatePassword', () => {
  it('20 caratteri con maiuscola, minuscola, cifra e simbolo, mai uguali', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = generatePassword();
      expect(p).toHaveLength(20);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[2-9]/);
      expect(p).toMatch(/[!#$%*+\-=?@_]/);
      expect(p).not.toMatch(/[0O1lI]/);
      seen.add(p);
    }
    expect(seen.size).toBe(200);
  });
});

describe('aliasFrom', () => {
  it('nome e cognome → nome.cognome, senza accenti né simboli', () => {
    expect(aliasFrom('Mario Rossi')).toBe('mario.rossi');
    expect(aliasFrom("  Niccolò D'Amico ")).toBe('niccolo.d.amico');
    expect(aliasFrom('Segreteria')).toBe('segreteria');
    expect(aliasFrom('---')).toBe('');
  });
});
