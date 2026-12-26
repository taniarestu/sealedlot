import {
  createPublicClient, createWalletClient, custom, fallback, http, parseAbi, defineChain,
  type Address,
} from 'viem';
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet, sepolia } from '@fhevm/sdk/chains';

const RPCS = [
  'https://bsc-testnet-dataseed.bnbchain.org',
  'https://data-seed-prebsc-1-s1.binance.org:8545',
  'https://bsc-testnet-rpc.publicnode.com',
];
const RPC = RPCS[0];
const CUSDC = '0xbD875FBC6048461f703691793049Da082CeF9e78' as Address;
const USDC = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC' as Address;
const DEMO = '0x378388ef9564b33d6380eff421087043ee9233fb';
const USD = 1_000_000n;

const chain = defineChain({
  id: 97,
  name: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
  blockExplorers: { default: { name: 'BscScan Testnet', url: 'https://testnet.bscscan.com' } },
});

const auctionAbi = parseAbi([
  'function issuer() view returns (address)',
  'function reservePrice() view returns (uint64)',
  'function biddingEnd() view returns (uint64)',
  'function metadataURI() view returns (string)',
  'function bidderCount() view returns (uint256)',
  'function closed() view returns (bool)',
  'function finalized() view returns (bool)',
  'function sold() view returns (bool)',
  'function winner() view returns (address)',
  'function clearingPrice() view returns (uint64)',
  'function outcomeHandle() view returns (bytes32)',
  'function close()',
  'function finalize(bytes32[] handlesList, bytes abiEncodedCleartexts, bytes decryptionProof)',
  'function claimRefund()',
  'function claimProceeds()',
]);
const erc20Abi = parseAbi([
  'function mint(address,uint256)',
  'function approve(address,uint256) returns (bool)',
]);
const cusdcAbi = parseAbi([
  'function wrap(address,uint256) returns (bytes32)',
  'function confidentialTransferAndCall(address,bytes32,bytes,bytes) returns (bytes32)',
]);

const $ = (id: string) => document.getElementById(id)!;
const logEl = $('log');
const log = (...a: unknown[]) => {
  logEl.textContent += a.map(String).join(' ') + '\n';
  logEl.scrollTop = logEl.scrollHeight;
};
const pub = createPublicClient({ chain, transport: fallback(RPCS.map((u) => http(u))) });

const params = new URLSearchParams(location.search);
const auctionInput = $('auction') as HTMLInputElement;
auctionInput.value = params.get('auction') ?? DEMO;
const auction = () => auctionInput.value.trim() as Address;

const fmtUsd = (v: bigint) => `${(Number(v) / 1e6).toLocaleString('en-US')} cUSDCMock`;
const short = (a: string) => (a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a);
// On-chain strings (e.g. metadataURI) are attacker-controlled for arbitrary
// auction addresses, so never interpolate them into innerHTML unescaped.
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
function amountOf(id: string): bigint {
  const raw = ($(id) as HTMLInputElement).value.trim();
  if (!/^\d+$/.test(raw) || BigInt(raw) === 0n) throw new Error('Enter a whole amount above zero.');
  return BigInt(raw) * USD;
}

async function loadLot() {
  const addr = auction();
  ($('explorer') as HTMLAnchorElement).href = `https://testnet.bscscan.com/address/${addr}`;
  const grid = $('lot-state');
  grid.innerHTML = '<p class="muted">Reading chain…</p>';
  try {
    const read = (fn: string) =>
      pub.readContract({ address: addr, abi: auctionAbi, functionName: fn as never });
    const [issuer, reserve, end, meta, count, closed, finalized, sold, winner, clearing] =
      await Promise.all([
        read('issuer'), read('reservePrice'), read('biddingEnd'), read('metadataURI'),
        read('bidderCount'), read('closed'), read('finalized'), read('sold'),
        read('winner'), read('clearingPrice'),
      ]) as [string, bigint, bigint, string, bigint, boolean, boolean, boolean, string, bigint];
    const endDate = new Date(Number(end) * 1000);
    const phase = finalized ? (sold ? 'Finalized · sold' : 'Finalized · unsold')
      : closed ? 'Closed · awaiting finalize'
      : Date.now() < endDate.getTime() ? 'Bidding open' : 'Bidding ended · ready to close';
    const stats: [string, string][] = [
      ['Phase', phase],
      ['Reserve price', fmtUsd(reserve)],
      ['Bidding ends', endDate.toUTCString()],
      ['Sealed bidders', count.toString()],
      ['Issuer', short(issuer)],
      ['Lot metadata', meta],
    ];
    if (finalized && sold) stats.push(['Winner', short(winner)], ['Clearing price', fmtUsd(clearing)]);
    grid.innerHTML = stats
      .map(([k, v]) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`)
      .join('');
  } catch (e) {
    grid.innerHTML = `<p class="muted">Could not read that contract: ${esc(String(e).slice(0, 200))}</p>`;
  }
}

// --- wallet ---
declare global { interface Window { ethereum?: never } }
let account: Address | undefined;
async function wallet() {
  if (!window.ethereum) throw new Error('No injected wallet found. Install MetaMask or similar.');
  const wc = createWalletClient({ chain, transport: custom(window.ethereum) });
  if (!account) [account] = await wc.requestAddresses();
  try {
    await wc.switchChain({ id: 97 });
  } catch {
    await wc.addChain({ chain });
    await wc.switchChain({ id: 97 });
  }
  $('connect').textContent = short(account);
  return wc;
}
async function send(label: string, hashPromise: Promise<`0x${string}`>) {
  const hash = await hashPromise;
  log(label, 'tx', hash);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  log(label, receipt.status);
  if (receipt.status !== 'success') throw new Error(`${label} reverted`);
  await loadLot();
  return receipt;
}
function busy(id: string, fn: () => Promise<void>) {
  $(id).addEventListener('click', async () => {
    const btn = $(id) as HTMLButtonElement;
    btn.disabled = true;
    try { await fn(); } catch (e) { log('Error:', String(e).slice(0, 400)); }
    btn.disabled = false;
  });
}

// --- FHE client (same preset proven in scripts/live-round.mjs) ---
let fhevm: ReturnType<typeof createFhevmClient> | undefined;
async function fhe() {
  if (fhevm) return fhevm;
  setFhevmRuntimeConfig({});
  await initFhevmRuntime();
  const sepoliaClient = createPublicClient({
    transport: http('https://ethereum-sepolia-rpc.publicnode.com'),
  });
  fhevm = createFhevmClient({
    publicClient: pub,
    chain: bscTestnet,
    options: { keyVerification: { chain: sepolia, client: sepoliaClient } },
  });
  return fhevm;
}

busy('connect', async () => { await wallet(); log('Connected', account); });
$('load').addEventListener('click', loadLot);

busy('shield', async () => {
  const amount = amountOf('shield-amount');
  const wc = await wallet();
  await send('mint', wc.writeContract({ account: account!, address: USDC, abi: erc20Abi, functionName: 'mint', args: [account!, amount] }));
  await send('approve', wc.writeContract({ account: account!, address: USDC, abi: erc20Abi, functionName: 'approve', args: [CUSDC, amount] }));
  await send('wrap', wc.writeContract({ account: account!, address: CUSDC, abi: cusdcAbi, functionName: 'wrap', args: [account!, amount] }));
  log('Shielded. Your cUSDCMock balance is now encrypted on-chain.');
});

busy('bid', async () => {
  const amount = amountOf('bid-amount');
  const wc = await wallet();
  log('Encrypting bid in your browser (relayer input proof can take ~30s)…');
  const enc = await (await fhe()).encryptValue({
    value: { type: 'uint64', value: amount },
    contractAddress: CUSDC,
    userAddress: account!,
  });
  log('Sealed handle', enc.encryptedValue);
  await send('bid', wc.writeContract({
    account: account!, address: CUSDC, abi: cusdcAbi,
    functionName: 'confidentialTransferAndCall',
    args: [auction(), enc.encryptedValue, enc.inputProof, '0x'],
  }));
  log('Bid sealed. Nobody, including the issuer, can read it.');
});

busy('close', async () => {
  const wc = await wallet();
  await send('close', wc.writeContract({ account: account!, address: auction(), abi: auctionAbi, functionName: 'close' }));
});
busy('finalize', async () => {
  const wc = await wallet();
  const handle = await pub.readContract({ address: auction(), abi: auctionAbi, functionName: 'outcomeHandle' });
  log('Asking the Zama relayer to publicly decrypt the outcome…');
  const res = await (await fhe()).decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
  const args = res.checkSignaturesArgs;
  await send('finalize', wc.writeContract({
    account: account!, address: auction(), abi: auctionAbi, functionName: 'finalize',
    args: [args.handlesList, args.abiEncodedCleartexts, args.decryptionProof],
  }));
});
busy('claim-refund', async () => {
  const wc = await wallet();
  await send('claimRefund', wc.writeContract({ account: account!, address: auction(), abi: auctionAbi, functionName: 'claimRefund' }));
});
busy('claim-proceeds', async () => {
  const wc = await wallet();
  await send('claimProceeds', wc.writeContract({ account: account!, address: auction(), abi: auctionAbi, functionName: 'claimProceeds' }));
});

loadLot();
