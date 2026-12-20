# SealedLot architecture

Confidential sealed-bid (Vickrey / second-price) auction for a single
tokenized RWA/treasury lot, settled in confidential ERC-7984 stablecoin
(cUSDCMock) on BNB Smart Chain testnet (chain 97), built with Zama FHE.

## Why confidentiality is essential

A public sealed-bid auction is a contradiction. Visible bids invite
front-running, collapse bid shading, enable collusion, and leak every
participant's valuation. With FHE the auctioneer itself never sees a bid,
yet the winner, the second price, and settlement are computed and verified
on-chain. If the bids were public, the application would break.

## Components

- `contracts/SealedLotAuction.sol` — auction core. Bids are escrowed via
  ERC-7984 `confidentialTransferAndCall`; repeat bids top up one sealed
  entry (max 16 bidders, issuer cannot bid, ties go to the earliest bidder
  via strict `gt` comparison, public reserve price, optional auditor).
- `contracts/interfaces/IERC7984Minimal.sol` — minimal local ERC-7984
  surface with signatures identical to the official token (the OpenZeppelin
  confidential contracts package currently pins an older fhevm solidity
  than the official Zama template).
- `contracts/mocks/MockConfidentialToken.sol` — local tests only, mirrors
  ERC-7984 semantics including the receiver callback.
- `frontend/` — Vite + TypeScript + viem + `@fhevm/sdk` (bscTestnet preset,
  Sepolia key verification, no API key on testnet). Reads the lot from a
  public RPC without a wallet; shield, sealed bid, close, finalize, and
  claims run from an injected wallet on chain 97.
- `scripts/live-round.mjs` — reproducible live testnet round.

## Outcome packing and finalization

The outcome is packed into one encrypted handle:
`clearingPrice << 16 | winnerIndex << 1 | sold`. After `close()`, only this
handle becomes publicly decryptable. Anyone fetches the public decryption
and KMS proof from the Zama relayer and calls `finalize(...)`; the contract
verifies with `FHE.checkSignatures`, so the result cannot be forged.
Settlement is pull-based and encrypted: losers reclaim their full bid, the
winner reclaims bid minus clearing price, the issuer collects the clearing
price.

## Who can decrypt what

| Data | Bidder (own) | Other bidders | Issuer | Auditor | Public |
|---|---|---|---|---|---|
| Individual bid | yes | no | no | no | no |
| Total escrow | no | no | no | aggregate only | no |
| Winner + clearing price | after close | after close | after close | after close | after close |

Public by design (stated honestly in the UI): bidder addresses, timing,
bidder count, reserve price, lot metadata, final clearing price.
Never revealed: losing bids, the winner's actual bid, confidential balances.

## Live on BSC testnet (verified)

- Demo lot `0x378388ef9564b33d6380eff421087043ee9233fb`, reserve
  100 cUSDCMock, bidding ends 2027-01-02 04:08 UTC, bidding open.
- Full live round on test instance
  `0xe3ea88299011b7593516d4904df94645126e9d3c`: shield 1,000 USDCMock,
  sealed bid 500, close, relayer public decryption + KMS proof finalize
  (sold, clearing price = 100 reserve), encrypted winner refund claimed.
  The winning bid itself was never revealed.
- cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`,
  USDCMock `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` (6 decimals).
- Live demo: https://taniarestu.github.io/sealedlot/

## Integrator notes

- The ERC-7984 receiver callback must
  `FHE.allowTransient(accepted, msg.sender)` or the real token reverts
  `ACLNotAllowed`. The local mock reproduces this.
- `@fhevm/sdk` on chain 97 needs `options.keyVerification` pointing at
  Sepolia, and `setFhevmRuntimeConfig({})` before init in Node.

## Tests

`npm test` — 11 passing (3 template FHECounter + 8 SealedLot: second price
with full loser refunds, single bidder pays reserve, no sale below reserve,
auditor aggregate only, tie to earliest bidder, top-up accumulation, guards,
no bidders unsold). Hardhat FHEVM mock, no network, no funds.

## Mainnet readiness

No oracle, no operator approval, pull settlement, bounded bidder set keeps
`close()` gas predictable. Remaining before mainnet: audit, factory for
multi-lot issuance, relayer/API-key configuration for mainnet, and a
production confidential stablecoin instead of the mock.
