export type UiLocale = 'en' | 'sw';

const UI_LABELS: Record<string, string> = {
  dao: 'Chama',
  daos: 'Chamas',
  createDao: 'Create Chama',
  proposals: 'Decisions',
  proposal: 'Decision',
  members: 'Members',
  treasury: 'Treasury',
  contributions: 'Contributions',
  meetings: 'Meetings',
  governance: 'Decision Style',
  createGroup: 'Create Chama',
  moveToWallet: 'Move to My Wallet',
  sendToTreasury: 'Send to Chama Treasury',
  temporaryLiquidity: 'Temporary Liquidity',
  selfCustodyVault: 'Self-Custody Vault',
};

const SW_LABELS: Record<string, string> = {
  dao: 'Chama',
  daos: 'Vyama',
  createDao: 'Anzisha Chama',
  proposals: 'Maamuzi',
  proposal: 'Uamuzi',
  members: 'Wanachama',
  treasury: 'Hazina ya Chama',
  contributions: 'Michango',
  meetings: 'Mikutano',
  governance: 'Mtindo wa Maamuzi',
  createGroup: 'Anzisha Chama',
  moveToWallet: 'Hamisha kwenda Pochi Yangu',
  sendToTreasury: 'Tuma kwenye Hazina ya Chama',
  temporaryLiquidity: 'Akiba ya Muda',
  selfCustodyVault: 'Pochi Yako Salama',
};

const LOCALE_STORAGE_KEY = 'mtaa_ui_locale';

export function getUiLocale(): UiLocale {
  if (typeof window === 'undefined') return 'en';
  const stored = window.localStorage?.getItem(LOCALE_STORAGE_KEY);
  return stored === 'sw' ? 'sw' : 'en';
}

export function setUiLocale(locale: UiLocale): void {
  if (typeof window !== 'undefined') {
    window.localStorage?.setItem(LOCALE_STORAGE_KEY, locale);
  }
}

export function t(key: string, locale: UiLocale = getUiLocale()) {
  if (locale === 'sw') {
    return SW_LABELS[key] ?? UI_LABELS[key] ?? key;
  }
  return UI_LABELS[key] ?? key;
}

export default UI_LABELS;
