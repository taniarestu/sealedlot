# SealedLot — confidential Vickrey auctions on BNB Chain

Zama Developer Program Season 6 (BNB Privacy Hackathon, Zama track) entry.
A single lot — e.g. a tokenized treasury/RWA lot — is auctioned for a
confidential ERC-7984 stablecoin (cUSDCMock on BSC testnet, chain 97).
Bids are escrowed encrypted; the contract computes the winner and the
second price under FHE. Only the packed outcome (winner, clearing price,
sold flag) ever becomes publicly decryptable. Losing bids, and the winner's
actual bid, stay sealed forever.

## Why confidentiality is essential

A public sealed-bid auction is a contradiction: visible bids invite
front-running, bid shading collapse, and collusion, and they leak every
institution's valuation. With FHE the auctioneer itself never sees a bid,
yet settlement is trustless and verifiable on-chain.

## Who can decrypt what

| Data | Bidder (own) | Other bidders | Issuer | Auditor | Public |
|---|---|---|---|---|---|
| Individual bid | yes | no | no | no | no |
| Total escrow | no | no | no | yes (aggregate only) | no |
| Winner + clearing price | after close | after close | after close | after close | after close |

## Flow

1. Issuer deploys `SealedLotAuction` (reserve price, bidding end, lot metadata).
2. Bidder shields USDCMock → cUSDCMock, then bids via
   `confidentialTransferAndCall` (amount encrypted client-side with the Zama SDK).
   Repeat bids top up the same sealed entry.
3. After the deadline anyone calls `close()` — top-2 computed under FHE,
   packed outcome made publicly decryptable.
4. Anyone fetches the public decryption + KMS proof from the Zama relayer
   and calls `finalize(...)`; the contract verifies via `FHE.checkSignatures`.
5. Pull settlement: losers reclaim full bids, winner reclaims
   bid − clearing price, issuer collects the clearing price — all encrypted.

## Develop

```bash
npm ci
npm run compile
npm test          # Hardhat FHEVM mock, no network, no funds
```

Contracts: `contracts/SealedLotAuction.sol`,
`contracts/interfaces/IERC7984Minimal.sol` (local minimal ERC-7984 surface —
OpenZeppelin Confidential Contracts currently pins an older fhevm solidity
than the official template), `contracts/mocks/MockConfidentialToken.sol`
(local tests only, never a real asset).

## Deploy (BSC testnet, after faucet)

```bash
npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
npx hardhat ignition deploy --network bscTestnet ignition/modules/SealedLot.ts \
  --parameters '{"SealedLotModule":{"biddingEnd":<unix-ts>,"reservePrice":100000000}}'
```

Frontend: `frontend/` — Vite + TypeScript + viem + `@fhevm/sdk`
(bscTestnet preset, no API key on testnet). Live demo:
https://taniarestu.github.io/sealedlot/ — reads the demo lot from a public
RPC without a wallet; shield, sealed bid, close, finalize and claims run
from an injected wallet on chain 97.

## Live on BSC testnet (chain 97, verified 2026-12-19)

- Demo lot: `0x378388ef9564b33d6380eff421087043ee9233fb`
  (reserve 100 cUSDCMock, bidding ends 2027-01-02 04:08 UTC).
- Full live round completed on a test instance
  `0xe3ea88299011b7593516d4904df94645126e9d3c`: shield 1,000 USDCMock,
  sealed bid 500, close, relayer public decryption + KMS proof finalize
  (sold, clearing price = 100 reserve), encrypted winner refund claimed.
  The winning bid itself was never revealed.
- Reproduce with `scripts/live-round.mjs`. Note for integrators: the
  ERC-7984 receiver callback must `FHE.allowTransient(accepted, msg.sender)`
  or the real token reverts `ACLNotAllowed`; and `@fhevm/sdk` on chain 97
  needs `options.keyVerification` pointing at Sepolia.

Scaffolded from the official `zama-ai/fhevm-hardhat-template`.

Documentation: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/SUBMISSION.md`](docs/SUBMISSION.md).
