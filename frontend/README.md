# SealedLot frontend

React-free Vite + TypeScript + viem + `@fhevm/sdk` demo for the SealedLot
confidential Vickrey auction on BNB Smart Chain testnet (chain 97).

```bash
npm install
npm run dev     # local demo
npm run build   # static dist/, host anywhere free (GitHub Pages etc.)
```

Reads the live demo lot from a public RPC without a wallet; bidding encrypts
the amount in-browser with the Zama SDK (bscTestnet preset, Sepolia
keyVerification, same as `../scripts/live-round.mjs`). Point it at another
auction with `?auction=0x...`.
