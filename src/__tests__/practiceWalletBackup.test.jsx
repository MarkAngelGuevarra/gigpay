import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import {
  BACKUP_KDF_ITERATIONS,
  backupFileName,
  backupPasswordProblem,
  createPracticeWalletBackup,
  openPracticeWalletBackup,
  readPracticeWalletBackup,
} from '../lib/practiceWalletBackup';

const wallet = Keypair.random();
const PASSWORD = 'correct horse battery';
const network = 'TESTNET';
const backupText = await createPracticeWalletBackup({ secretKey: wallet.secret(), network, password: PASSWORD });
const edited = (changes) => JSON.stringify({ ...JSON.parse(backupText), ...changes });

describe('Practice wallet backup file (D2)', () => {
  it('opens with the right password and returns the same wallet', async () => {
    await expect(openPracticeWalletBackup(backupText, PASSWORD, { network })).resolves.toEqual({
      publicKey: wallet.publicKey(),
      secretKey: wallet.secret(),
    });
  });

  it('uses the encryption settings from the spec and fresh randomness for every file', async () => {
    const file = JSON.parse(backupText);
    expect(file).toMatchObject({
      schemaVersion: 1,
      kdf: 'PBKDF2-SHA256',
      iterations: 600_000,
      cipher: 'AES-256-GCM',
      network,
      publicKey: wallet.publicKey(),
    });
    expect(atob(file.saltB64)).toHaveLength(16);
    expect(atob(file.ivB64)).toHaveLength(12);
    const second = JSON.parse(await createPracticeWalletBackup({ secretKey: wallet.secret(), network, password: PASSWORD }));
    expect(second.saltB64).not.toBe(file.saltB64);
    expect(second.ivB64).not.toBe(file.ivB64);
    expect(second.ciphertextB64).not.toBe(file.ciphertextB64);
  });

  it('never contains the secret key or the password in any readable form', () => {
    const rawSeed = wallet.rawSecretKey();
    for (const secret of [
      wallet.secret(),
      PASSWORD,
      Buffer.from(rawSeed).toString('hex'),
      Buffer.from(rawSeed).toString('base64'),
      Buffer.from(wallet.secret()).toString('base64'),
    ]) {
      expect(backupText).not.toContain(secret);
    }
  });

  it('accepts the same password typed with composed or decomposed characters', async () => {
    const text = await createPracticeWalletBackup({ secretKey: wallet.secret(), network, password: 'Pi\u00f1a colada 9' });
    await expect(openPracticeWalletBackup(text, 'Pin\u0303a colada 9', { network })).resolves.toMatchObject({ publicKey: wallet.publicKey() });
  });

  it('refuses a wrong or empty password', async () => {
    await expect(openPracticeWalletBackup(backupText, 'wrong password 1', { network })).rejects.toMatchObject({ code: 'BACKUP_WRONG_PASSWORD' });
    await expect(openPracticeWalletBackup(backupText, '', { network })).rejects.toMatchObject({ code: 'BACKUP_WRONG_PASSWORD' });
  });

  it('refuses a file whose address, network or contents were changed', async () => {
    const otherAddress = Keypair.random().publicKey();
    await expect(openPracticeWalletBackup(edited({ publicKey: otherAddress }), PASSWORD, { network })).rejects.toMatchObject({ code: 'BACKUP_WRONG_PASSWORD' });
    // Relabelled for another network: the label matches there, but the encryption was bound to Testnet.
    await expect(openPracticeWalletBackup(edited({ network: 'STANDALONE' }), PASSWORD, { network: 'STANDALONE' })).rejects.toMatchObject({ code: 'BACKUP_WRONG_PASSWORD' });
    const { ciphertextB64 } = JSON.parse(backupText);
    const flipped = `${ciphertextB64[0] === 'A' ? 'B' : 'A'}${ciphertextB64.slice(1)}`;
    await expect(openPracticeWalletBackup(edited({ ciphertextB64: flipped }), PASSWORD, { network })).rejects.toMatchObject({ code: 'BACKUP_WRONG_PASSWORD' });
  });

  it('refuses a backup from another network before asking for a password', () => {
    expect(() => readPracticeWalletBackup(edited({ network: 'PUBLIC' }), { network })).toThrow(/another Stellar network/);
  });

  it('refuses anything that is not a GigPay backup, including a pasted secret key', () => {
    for (const text of [
      '',
      'not json',
      'null',
      '[]',
      wallet.secret(),
      JSON.stringify({ secretKey: wallet.secret() }),
      edited({ type: 'something-else' }),
      edited({ schemaVersion: 2 }),
      edited({ iterations: 1 }),
      edited({ kdf: 'none' }),
      edited({ cipher: 'AES-128-CBC' }),
      edited({ publicKey: 'GABC' }),
      edited({ saltB64: 'AA==' }),
      edited({ ivB64: '***' }),
      edited({ padding: 'x'.repeat(20_000) }),
    ]) {
      expect(() => readPracticeWalletBackup(text, { network }), text.slice(0, 40)).toThrow(/not a GigPay practice wallet backup/);
    }
  });

  it('asks for a password of at least 10 characters, typed the same way twice', async () => {
    expect(backupPasswordProblem('short', 'short')).toMatch(/at least 10/);
    expect(backupPasswordProblem(undefined, undefined)).toMatch(/at least 10/);
    expect(backupPasswordProblem(PASSWORD, `${PASSWORD}!`)).toMatch(/don't match/);
    expect(backupPasswordProblem(PASSWORD, PASSWORD)).toBeNull();
    await expect(createPracticeWalletBackup({ secretKey: wallet.secret(), network, password: 'short' })).rejects.toMatchObject({ code: 'BACKUP_PASSWORD_WEAK' });
  });

  it('names the file after the wallet, without its full address', () => {
    expect(backupFileName(wallet.publicKey())).toBe(
      `gigpay-practice-wallet-${wallet.publicKey().slice(0, 4)}-${wallet.publicKey().slice(-4)}.json`
    );
    expect(BACKUP_KDF_ITERATIONS).toBe(600_000);
  });
});
