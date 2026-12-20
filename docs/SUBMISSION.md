# HackQuest submission draft — Zama track, BNB Privacy Hackathon

Deadline: 15 Jan 2027 23:59 UTC. Workshop: 22 Dec 2026 17:00 WIB.

## Project name

SealedLot — confidential Vickrey auctions on BNB Chain

## One-liner

Sealed-bid, second-price auctions for tokenized RWA/treasury lots where
nobody — not even the auctioneer — ever sees a bid, settled in confidential
ERC-7984 stablecoin with Zama FHE on BNB Smart Chain testnet.

## Links

- Codebase: https://github.com/taniarestu/sealedlot
- Live demo: https://taniarestu.github.io/sealedlot/
- Demo lot (BSC testnet): `0x378388ef9564b33d6380eff421087043ee9233fb`
- X post: TODO (thread tagging @zama and @BNBCHAIN, #ZamaDeveloperProgram)
- Video pitch (3 min): TODO

## Description

A public sealed-bid auction is a contradiction: visible bids invite
front-running, collapse bid shading, enable collusion, and leak every
institution's valuation. SealedLot escrows bids encrypted via ERC-7984
`confidentialTransferAndCall`, computes the winner and the second price
under FHE, and makes only the packed outcome (winner, clearing price, sold)
publicly decryptable, verified on-chain with `FHE.checkSignatures`.
Losing bids and the winner's actual bid stay sealed forever. Settlement is
pull-based and encrypted; an optional auditor can decrypt only the total
escrow aggregate.

## Verified live round (BSC testnet, chain 97)

Shield 1,000 USDCMock into cUSDCMock, sealed bid 500 on test instance
`0xe3ea88299011b7593516d4904df94645126e9d3c`, close, relayer public
decryption + KMS proof finalize (sold, clearing price = 100 reserve),
encrypted winner refund claimed. 11 tests passing locally.

## Checklist

- [x] Working app on BSC testnet (contract + frontend + live demo)
- [x] Codebase public with documentation (`README.md`, `docs/ARCHITECTURE.md`)
- [ ] Register on HackQuest, Zama track (needs browser login)
- [ ] Video pitch, 3 minutes
- [ ] X thread tagging @zama and @BNBCHAIN with #ZamaDeveloperProgram
- [ ] Submit on HackQuest well before 15 Jan 2027 23:59 UTC
