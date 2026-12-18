/**
 * The same end-to-end suite as treasury-withdrawal-lifecycle.test.ts, run against a 6-decimal token (USDC and USDT on Celo)
 * instead of the 18-decimal Mento dollar. Amounts, fees, proposals and books must all agree.
 */
process.env.TEST_TOKEN_DECIMALS = '6';
await import('./treasury-withdrawal-lifecycle.test');
export {};
