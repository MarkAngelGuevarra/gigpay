import { varialConnector } from './varialConnector.js';
import { albedoConnector, xbullConnector } from './kitConnectors.js';

const ACTIVE_WALLET_KEY = 'gigpay_wallet_id';

/** The non-custodial wallets people can connect, in the order they are offered. */
export const WALLETS = Object.freeze([
  {
    id: 'varial',
    label: 'Varial Wallet',
    detail: 'Browser extension, formerly Freighter',
    installUrl: 'https://varialwallet.com/',
    connector: varialConnector,
  },
  {
    id: 'xbull',
    label: 'xBull',
    detail: 'Browser extension or web wallet',
    installUrl: 'https://xbull.app/',
    connector: xbullConnector,
  },
  {
    id: 'albedo',
    label: 'Albedo',
    detail: 'Web wallet, nothing to install',
    installUrl: 'https://albedo.link/',
    connector: albedoConnector,
  },
]);

export const findWallet = (id) => WALLETS.find((wallet) => wallet.id === id) || null;

/** The wallet this browser connected with. Varial was the only one before xBull and Albedo, so it is the default. */
export const getActiveWallet = () => {
  try {
    return findWallet(localStorage.getItem(ACTIVE_WALLET_KEY)) || WALLETS[0];
  } catch {
    return WALLETS[0];
  }
};

export const rememberActiveWallet = (id) => {
  try {
    localStorage.setItem(ACTIVE_WALLET_KEY, id);
  } catch (error) {
    console.warn('Wallet choice storage notice:', error);
  }
};

export const forgetActiveWallet = () => {
  try {
    localStorage.removeItem(ACTIVE_WALLET_KEY);
  } catch (error) {
    console.warn('Wallet choice storage notice:', error);
  }
};
