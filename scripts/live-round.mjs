// SealedLot live round on BNB Smart Chain testnet (chain 97).
// Deploys a short test auction (issuer = dead address, so the deployer
// wallet can act as bidder), shields USDCMock -> cUSDCMock, places one
// encrypted bid, closes, public-decrypts the packed outcome via the Zama
// relayer, finalizes on-chain and claims the winner refund.
// Then deploys the public demo lot (issuer = deployer, 14 days).
// The deployer key is read from RESTU_KEY_FILE in-process and never printed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet, sepolia } from '@fhevm/sdk/chains';

const RPC = 'https://bsc-testnet-rpc.publicnode.com';
const CUSDC = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const USDC = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
const USD = 1_000_000n;
const STATE = new URL('../../hidden_files/live-2026-12-19.json', import.meta.url).pathname;

const chain = defineChain({
  id: 97,
  name: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});
const keyFile = process.env.RESTU_KEY_FILE;
if (!keyFile) throw new Error('RESTU_KEY_FILE not set');
const { privateKey, address: expected } = JSON.parse(readFileSync(keyFile, 'utf8'));
const account = privateKeyToAccount(privateKey);
if (account.address.toLowerCase() !== expected.toLowerCase()) throw new Error('key/address mismatch');

const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ account, chain, transport: http(RPC) });
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function send(label, hashPromise) {
  const hash = await hashPromise;
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  log(label, hash, 'status', receipt.status, 'gas', receipt.gasUsed.toString());
  if (receipt.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
  state.txs = { ...(state.txs ?? {}), [label]: hash };
  save();
  return receipt;
}

const erc20Abi = parseAbi([
  'function mint(address,uint256)',
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
]);
const cusdcAbi = parseAbi([
  'function wrap(address,uint256) returns (bytes32)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function confidentialTransferAndCall(address,bytes32,bytes,bytes) returns (bytes32)',
]);
const artifact = JSON.parse(
  readFileSync(new URL('../artifacts/contracts/SealedLotAuction.sol/SealedLotAuction.json', import.meta.url), 'utf8'),
);
const auctionAbi = artifact.abi;

log('deployer', account.address, 'balance tBNB wei', (await pub.getBalance({ address: account.address })).toString());

// 1) Shield: mint USDCMock, approve, wrap into cUSDCMock (skip if already done).
if (!state.shielded) {
  await send('mintUsdc', wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: 'mint', args: [account.address, 1_000n * USD] }));
  await send('approve', wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: 'approve', args: [CUSDC, 1_000n * USD] }));
  await send('wrap', wallet.writeContract({ address: CUSDC, abi: cusdcAbi, functionName: 'wrap', args: [account.address, 1_000n * USD] }));
  state.shielded = true; save();
}
log('confBalanceHandle', await pub.readContract({ address: CUSDC, abi: cusdcAbi, functionName: 'confidentialBalanceOf', args: [account.address] }));

// 2) Deploy short test auction; issuer is a dead address so deployer can bid.
if (!state.testAuction) {
  const end = BigInt(Math.floor(Date.now() / 1000) + 300);
  const hash = await wallet.deployContract({
    abi: auctionAbi, bytecode: artifact.bytecode,
    args: [CUSDC, '0x000000000000000000000000000000000000dEaD', 100n * USD, end, 'ipfs://sealedlot/live-test-2026-12-19'],
  });
  const receipt = await send('deployTestAuction', Promise.resolve(hash));
  state.testAuction = receipt.contractAddress;
  state.testBiddingEnd = end.toString();
  save();
}
const auction = state.testAuction;
log('testAuction', auction, 'biddingEnd', state.testBiddingEnd);

// 3) Encrypted bid of 500 via the Zama SDK + relayer input proof.
setFhevmRuntimeConfig({ logger: { warn: (...a) => log('SDK WARN', ...a), error: (...a) => log('SDK ERR', ...a) } });
await initFhevmRuntime();
const sepoliaClient = createPublicClient({ transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
const fhevm = createFhevmClient({
  publicClient: pub,
  chain: bscTestnet,
  options: { keyVerification: { chain: sepolia, client: sepoliaClient } },
});
if (!state.bidPlaced) {
  const enc = await fhevm.encryptValue({
    value: { type: 'uint64', value: 500n * USD },
    contractAddress: CUSDC,
    userAddress: account.address,
  });
  log('encrypted bid handle', enc.encryptedValue);
  await send('bid', wallet.writeContract({
    address: CUSDC, abi: cusdcAbi, functionName: 'confidentialTransferAndCall',
    args: [auction, enc.encryptedValue, enc.inputProof, '0x'],
  }));
  state.bidPlaced = true; save();
}
log('bidderCount', (await pub.readContract({ address: auction, abi: auctionAbi, functionName: 'bidderCount' })).toString());
log('bidHandle', await pub.readContract({ address: auction, abi: auctionAbi, functionName: 'bidHandleOf', args: [account.address] }));

// 4) Wait for deadline, close, public-decrypt outcome, finalize, claim refund.
const waitMs = Number(BigInt(state.testBiddingEnd) * 1000n - BigInt(Date.now())) + 15_000;
if (waitMs > 0) { log('waiting ms', waitMs); await new Promise((r) => setTimeout(r, waitMs)); }
if (!state.closed) {
  await send('close', wallet.writeContract({ address: auction, abi: auctionAbi, functionName: 'close' }));
  state.closed = true; save();
}
const outcomeHandle = await pub.readContract({ address: auction, abi: auctionAbi, functionName: 'outcomeHandle' });
log('outcomeHandle', outcomeHandle);
if (!state.finalized) {
  const res = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [outcomeHandle] });
  log('clearValues', JSON.stringify(res.clearValues, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
  const args = res.checkSignaturesArgs;
  await send('finalize', wallet.writeContract({
    address: auction, abi: auctionAbi, functionName: 'finalize',
    args: [args.handlesList, args.abiEncodedCleartexts, args.decryptionProof],
  }));
  state.finalized = true; save();
}
for (const fn of ['sold', 'winner', 'clearingPrice', 'lotOwner']) {
  log(fn, String(await pub.readContract({ address: auction, abi: auctionAbi, functionName: fn })));
}
if (!state.refundClaimed) {
  await send('claimRefund', wallet.writeContract({ address: auction, abi: auctionAbi, functionName: 'claimRefund' }));
  state.refundClaimed = true; save();
}

// 5) Public demo lot: issuer = deployer, reserve 100, 14 days.
if (!state.demoAuction) {
  const end = BigInt(Math.floor(Date.now() / 1000) + 14 * 86_400);
  const hash = await wallet.deployContract({
    abi: auctionAbi, bytecode: artifact.bytecode,
    args: [CUSDC, account.address, 100n * USD, end, 'ipfs://sealedlot/treasury-lot-1'],
  });
  const receipt = await send('deployDemoAuction', Promise.resolve(hash));
  state.demoAuction = receipt.contractAddress;
  state.demoBiddingEnd = end.toString();
  save();
}
log('demoAuction', state.demoAuction, 'biddingEnd', state.demoBiddingEnd);
log('final balance tBNB wei', (await pub.getBalance({ address: account.address })).toString());
log('DONE');
