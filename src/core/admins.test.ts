import { describe, expect, it } from 'vitest';
import { isAccount, missingInviteScopes, tokenScopes, validEmail } from './admins';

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
  });
  it('dice cosa manca per l’invito', () => {
    expect(missingInviteScopes(jwt({ scp: 'User.Read.All' }))).toEqual(['User.Invite.All', 'RoleManagement.ReadWrite.Directory']);
    expect(missingInviteScopes(jwt({ scp: 'user.invite.all RoleManagement.ReadWrite.Directory' }))).toEqual([]);
    expect(missingInviteScopes(jwt({ scp: 'Directory.ReadWrite.All' }))).toEqual(['RoleManagement.ReadWrite.Directory']);
  });
  it('token illeggibile: non blocca, decide Graph', () => {
    expect(missingInviteScopes('opaco')).toEqual([]);
  });
});

describe('validEmail', () => {
  it('accetta un indirizzo e rifiuta il resto', () => {
    expect(validEmail('a.b@ditta.it')).toBe(true);
    expect(validEmail('a.b@ditta')).toBe(false);
    expect(validEmail('a b@ditta.it')).toBe(false);
  });
});
