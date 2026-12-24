/**
 * The practice wallet's backup file (Sprint 2 D2, docs/CONTRACT_V2_SPEC.md section 5.2).
 *
 * The secret key is encrypted in this browser with the person's own password; only the encrypted file ever leaves
 * this module. The address and network in the file are readable, and are bound into the encryption (AES-GCM
 * additional data), so a file whose address or network was edited can't be opened.
 */
import * as StellarSdk from '@stellar/stellar-sdk';

export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_KDF = 'PBKDF2-SHA256';
export const BACKUP_KDF_ITERATIONS = 600_000;
export const BACKUP_CIPHER = 'AES-256-GCM';
export const MIN_BACKUP_PASSWORD_LENGTH = 10;
export const MAX_BACKUP_FILE_BYTES = 10_000;

const BACKUP_TYPE = 'gigpay-practice-wallet-backup';
const SALT_BYTES = 16;
const IV_BYTES = 12;

const backupError = (code, message) => Object.assign(new Error(message), { code });

const NOT_A_BACKUP = 'This is not a GigPay practice wallet backup file. Choose the .json file you downloaded from GigPay.';

const getCrypto = () => {
  const webCrypto = globalThis.crypto;
  if (!webCrypto?.subtle) {
    throw backupError('BACKUP_UNSUPPORTED', "This browser can't encrypt a backup here. Open GigPay at https://www.gigpay.tech in an up-to-date browser.");
  }
  return webCrypto;
};

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));

const fromBase64 = (value, expectedLength = null) => {
  let bytes;
  try {
    bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    throw backupError('BACKUP_INVALID', NOT_A_BACKUP);
  }
  if (expectedLength !== null && bytes.length !== expectedLength) throw backupError('BACKUP_INVALID', NOT_A_BACKUP);
  return bytes;
};

const deriveKey = async (webCrypto, password, salt, usage) => {
  // NFKC: the same password typed on a phone and on a computer can arrive as different characters.
  const passwordBytes = new TextEncoder().encode(password.normalize('NFKC'));
  try {
    const material = await webCrypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey']);
    return await webCrypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: BACKUP_KDF_ITERATIONS },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage]
    );
  } finally {
    passwordBytes.fill(0);
  }
};

const boundData = ({ network, publicKey }) =>
  new TextEncoder().encode(`${BACKUP_TYPE}:${BACKUP_SCHEMA_VERSION}:${network}:${publicKey}`);

/** Why this password can't protect a backup, or null when it can. */
export const backupPasswordProblem = (password, repeated) => {
  if (String(password || '').length < MIN_BACKUP_PASSWORD_LENGTH) {
    return `Use at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`;
  }
  return password === repeated ? null : "The two passwords don't match.";
};

export const backupFileName = (publicKey) =>
  `gigpay-practice-wallet-${publicKey.slice(0, 4)}-${publicKey.slice(-4)}.json`;

/** Encrypts a practice wallet's secret key and returns the text of its backup file. */
export const createPracticeWalletBackup = async ({ secretKey, network, password }) => {
  if (backupPasswordProblem(password, password)) {
    throw backupError('BACKUP_PASSWORD_WEAK', backupPasswordProblem(password, password));
  }
  const webCrypto = getCrypto();
  const publicKey = StellarSdk.Keypair.fromSecret(secretKey).publicKey();
  const salt = webCrypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = webCrypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(webCrypto, password, salt, 'encrypt');
  const secretBytes = new TextEncoder().encode(secretKey);
  let ciphertext;
  try {
    ciphertext = await webCrypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: boundData({ network, publicKey }) },
      key,
      secretBytes
    );
  } finally {
    secretBytes.fill(0);
  }
  return `${JSON.stringify({
    type: BACKUP_TYPE,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    network,
    publicKey,
    kdf: BACKUP_KDF,
    iterations: BACKUP_KDF_ITERATIONS,
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    cipher: BACKUP_CIPHER,
    ciphertextB64: toBase64(new Uint8Array(ciphertext)),
  }, null, 2)}\n`;
};

/**
 * Checks a backup file without opening it, so the screen can show which wallet it holds before asking for the
 * password. Only the exact settings GigPay writes are accepted: a file can't ask for weaker encryption.
 */
export const readPracticeWalletBackup = (text, { network }) => {
  if (typeof text !== 'string' || text.length > MAX_BACKUP_FILE_BYTES) throw backupError('BACKUP_INVALID', NOT_A_BACKUP);
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw backupError('BACKUP_INVALID', NOT_A_BACKUP);
  }
  if (
    file?.type !== BACKUP_TYPE ||
    file.schemaVersion !== BACKUP_SCHEMA_VERSION ||
    file.kdf !== BACKUP_KDF ||
    file.iterations !== BACKUP_KDF_ITERATIONS ||
    file.cipher !== BACKUP_CIPHER ||
    !StellarSdk.StrKey.isValidEd25519PublicKey(file.publicKey)
  ) {
    throw backupError('BACKUP_INVALID', NOT_A_BACKUP);
  }
  if (file.network !== network) {
    throw backupError('BACKUP_WRONG_NETWORK', `This backup is for another Stellar network. GigPay practice wallets here only work on ${network}.`);
  }
  return {
    publicKey: file.publicKey,
    network: file.network,
    salt: fromBase64(file.saltB64, SALT_BYTES),
    iv: fromBase64(file.ivB64, IV_BYTES),
    ciphertext: fromBase64(file.ciphertextB64),
  };
};

/** Opens a backup file with its password and returns the wallet in it. */
export const openPracticeWalletBackup = async (text, password, { network }) => {
  const backup = readPracticeWalletBackup(text, { network });
  const webCrypto = getCrypto();
  const key = await deriveKey(webCrypto, String(password || ''), backup.salt, 'decrypt');
  let secretBytes;
  try {
    secretBytes = new Uint8Array(await webCrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: backup.iv, additionalData: boundData(backup) },
      key,
      backup.ciphertext
    ));
  } catch {
    throw backupError('BACKUP_WRONG_PASSWORD', "That password doesn't open this backup, or the file was changed. Check the password and try again.");
  }
  const secretKey = new TextDecoder().decode(secretBytes);
  secretBytes.fill(0);
  if (
    !StellarSdk.StrKey.isValidEd25519SecretSeed(secretKey) ||
    StellarSdk.Keypair.fromSecret(secretKey).publicKey() !== backup.publicKey
  ) {
    throw backupError('BACKUP_INVALID', NOT_A_BACKUP);
  }
  return { publicKey: backup.publicKey, secretKey };
};
