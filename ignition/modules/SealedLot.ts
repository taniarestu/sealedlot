import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

// SealedLot on BNB Smart Chain testnet (chain 97).
// Payment token = Zama's official cUSDCMock confidential wrapper
// (verified on-chain 2026-12-18: symbol "cUSDCMock", 6 decimals).
// Do NOT deploy before the deployer wallet holds tBNB from a faucet.
const CUSDC_MOCK_BSC_TESTNET = '0xbD875FBC6048461f703691793049Da082CeF9e78';

export default buildModule('SealedLotModule', (m) => {
  const issuer = m.getAccount(0);
  const reservePrice = m.getParameter('reservePrice', 100_000_000n); // 100 cUSDCMock
  const biddingDurationSeconds = m.getParameter('biddingDurationSeconds', 86_400n);
  const metadataURI = m.getParameter('metadataURI', 'ipfs://sealedlot/treasury-lot-1');

  // Ignition has no block.timestamp; biddingEnd is passed as an absolute
  // unix timestamp parameter at deploy time.
  const biddingEnd = m.getParameter('biddingEnd', 0n);
  void biddingDurationSeconds;

  const auction = m.contract('SealedLotAuction', [
    CUSDC_MOCK_BSC_TESTNET,
    issuer,
    reservePrice,
    biddingEnd,
    metadataURI,
  ]);

  return { auction };
});
