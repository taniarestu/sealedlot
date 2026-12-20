import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

// SealedLot: confidential Vickrey (second-price) auction.
// Bids are escrowed in an ERC-7984 confidential token via
// confidentialTransferAndCall. Only the packed outcome
// (clearing price, winner index, sold flag) is publicly decryptable;
// individual bids never are.
void describe('SealedLotAuction', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [issuer, alice, bob, carol, auditor] = await viem.getWalletClients();
  const testClient = await viem.getTestClient();
  const publicClient = await viem.getPublicClient();

  const USD = 1_000_000n; // cUSDCMock has 6 decimals

  async function setup(reserve: bigint) {
    const token = await viem.deployContract('MockConfidentialToken');
    const block = await publicClient.getBlock();
    const biddingEnd = block.timestamp + 3600n;
    const auction = await viem.deployContract('SealedLotAuction', [
      token.address,
      issuer.account.address,
      reserve,
      biddingEnd,
      'ipfs://sealedlot/treasury-lot-1',
    ]);
    return { token, auction, biddingEnd };
  }

  async function mint(token: any, who: any, amount: bigint) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount,
      contractAddress: token.address,
      userAddress: who.account.address,
    });
    const tokenAs = await viem.getContractAt('MockConfidentialToken', token.address, {
      client: { wallet: who },
    });
    await tokenAs.write.mint([who.account.address, enc.externalEuint64, enc.inputProof]);
  }

  async function bid(token: any, auction: any, who: any, amount: bigint) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount,
      contractAddress: token.address,
      userAddress: who.account.address,
    });
    const tokenAs = await viem.getContractAt('MockConfidentialToken', token.address, {
      client: { wallet: who },
    });
    await tokenAs.write.confidentialTransferAndCall([
      auction.address,
      enc.externalEuint64,
      enc.inputProof,
      '0x',
    ]);
  }

  async function balanceOf(token: any, who: any): Promise<bigint> {
    const handle = await token.read.confidentialBalanceOf([who.account.address]);
    return fhevm.helpers.decryptUint64({
      euint64: handle,
      contractAddress: token.address,
      userAddress: who.account.address,
    });
  }

  async function closeAndFinalize(auction: any) {
    await testClient.increaseTime({ seconds: 3601 });
    await testClient.mine({ blocks: 1 });
    await auction.write.close();
    const outcomeHandle = await auction.read.outcomeHandle();
    const { checkSignaturesArgs } =
      await fhevm.helpers.decryptPublicUint128WithSignatures({ euint128: outcomeHandle });
    await auction.write.finalize([
      checkSignaturesArgs.handlesList,
      checkSignaturesArgs.abiEncodedCleartexts,
      checkSignaturesArgs.decryptionProof,
    ]);
  }

  void it('winner pays second price, losers refunded in full, bids stay sealed', async function () {
    const { token, auction } = await setup(100n * USD);
    for (const [who, amt] of [
      [alice, 500n * USD],
      [bob, 300n * USD],
      [carol, 200n * USD],
    ] as const) {
      await mint(token, who, 1_000n * USD);
      await bid(token, auction, who, amt);
    }
    assert.equal(await auction.read.bidderCount(), 3n);

    // Each bidder can decrypt only their own bid.
    const aliceBid = await fhevm.helpers.decryptUint64({
      euint64: await auction.read.bidHandleOf([alice.account.address]),
      contractAddress: auction.address,
      userAddress: alice.account.address,
    });
    assert.equal(aliceBid, 500n * USD);

    await closeAndFinalize(auction);
    assert.equal(await auction.read.sold(), true);
    assert.equal(
      (await auction.read.winner()).toLowerCase(),
      alice.account.address.toLowerCase(),
    );
    assert.equal(await auction.read.clearingPrice(), 300n * USD);

    // Pull-based settlement.
    const auctionAs = async (who: any) =>
      viem.getContractAt('SealedLotAuction', auction.address, { client: { wallet: who } });
    await (await auctionAs(alice)).write.claimRefund();
    await (await auctionAs(bob)).write.claimRefund();
    await (await auctionAs(carol)).write.claimRefund();
    await (await auctionAs(issuer)).write.claimProceeds();

    // Alice: 1000 - 500 escrow + 200 refund (500-300) = 700. Bob/Carol whole.
    assert.equal(await balanceOf(token, alice), 700n * USD);
    assert.equal(await balanceOf(token, bob), 1_000n * USD);
    assert.equal(await balanceOf(token, carol), 1_000n * USD);
    assert.equal(await balanceOf(token, issuer), 300n * USD);
  });

  void it('single bidder pays the reserve price', async function () {
    const { token, auction } = await setup(100n * USD);
    await mint(token, alice, 1_000n * USD);
    await bid(token, auction, alice, 500n * USD);
    await closeAndFinalize(auction);
    assert.equal(await auction.read.sold(), true);
    assert.equal(await auction.read.clearingPrice(), 100n * USD);
  });

  void it('no sale below reserve: everyone refunded, issuer gets nothing', async function () {
    const { token, auction } = await setup(1_000n * USD);
    await mint(token, alice, 1_000n * USD);
    await mint(token, bob, 1_000n * USD);
    await bid(token, auction, alice, 500n * USD);
    await bid(token, auction, bob, 300n * USD);
    await closeAndFinalize(auction);
    assert.equal(await auction.read.sold(), false);

    const auctionAs = async (who: any) =>
      viem.getContractAt('SealedLotAuction', auction.address, { client: { wallet: who } });
    await (await auctionAs(alice)).write.claimRefund();
    await (await auctionAs(bob)).write.claimRefund();
    await (await auctionAs(issuer)).write.claimProceeds();
    assert.equal(await balanceOf(token, alice), 1_000n * USD);
    assert.equal(await balanceOf(token, bob), 1_000n * USD);
    assert.equal(await balanceOf(token, issuer), 0n);
  });

  void it('auditor can decrypt total escrow but that is the only aggregate', async function () {
    const { token, auction } = await setup(100n * USD);
    const auctionAsIssuer = await viem.getContractAt('SealedLotAuction', auction.address, {
      client: { wallet: issuer },
    });
    await auctionAsIssuer.write.setAuditor([auditor.account.address]);
    await mint(token, alice, 1_000n * USD);
    await mint(token, bob, 1_000n * USD);
    await bid(token, auction, alice, 500n * USD);
    await bid(token, auction, bob, 300n * USD);
    await testClient.increaseTime({ seconds: 3601 });
    await testClient.mine({ blocks: 1 });
    await auction.write.close();
    const total = await fhevm.helpers.decryptUint64({
      euint64: await auction.read.totalEscrowHandle(),
      contractAddress: auction.address,
      userAddress: auditor.account.address,
    });
    assert.equal(total, 800n * USD);
  });

  void it('tie: earliest bidder wins and pays the tied amount', async function () {
    const { token, auction } = await setup(100n * USD);
    await mint(token, alice, 1_000n * USD);
    await mint(token, bob, 1_000n * USD);
    await bid(token, auction, alice, 400n * USD);
    await bid(token, auction, bob, 400n * USD);
    await closeAndFinalize(auction);
    assert.equal(await auction.read.sold(), true);
    assert.equal((await auction.read.winner()).toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(await auction.read.clearingPrice(), 400n * USD);
  });

  void it('top-up bids accumulate into one sealed entry', async function () {
    const { token, auction } = await setup(100n * USD);
    await mint(token, alice, 1_000n * USD);
    await mint(token, bob, 1_000n * USD);
    await bid(token, auction, alice, 200n * USD);
    await bid(token, auction, alice, 250n * USD);
    await bid(token, auction, bob, 300n * USD);
    assert.equal(await auction.read.bidderCount(), 2n);
    const aliceBid = await fhevm.helpers.decryptUint64({
      euint64: await auction.read.bidHandleOf([alice.account.address]),
      contractAddress: auction.address,
      userAddress: alice.account.address,
    });
    assert.equal(aliceBid, 450n * USD);
    await closeAndFinalize(auction);
    assert.equal((await auction.read.winner()).toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(await auction.read.clearingPrice(), 300n * USD);
  });

  void it('guards: issuer cannot bid, no early close, no late bid, no double claim', async function () {
    const { token, auction } = await setup(100n * USD);
    await mint(token, issuer, 1_000n * USD);
    await mint(token, alice, 1_000n * USD);
    await assert.rejects(bid(token, auction, issuer, 500n * USD));
    await assert.rejects(auction.write.close());
    await bid(token, auction, alice, 500n * USD);
    const auctionAsAlice = await viem.getContractAt('SealedLotAuction', auction.address, {
      client: { wallet: alice },
    });
    await assert.rejects(auctionAsAlice.write.claimRefund());
    await testClient.increaseTime({ seconds: 3601 });
    await testClient.mine({ blocks: 1 });
    await assert.rejects(bid(token, auction, alice, 10n * USD));
    await auction.write.close();
    const outcomeHandle = await auction.read.outcomeHandle();
    const { checkSignaturesArgs } =
      await fhevm.helpers.decryptPublicUint128WithSignatures({ euint128: outcomeHandle });
    // Forged outcome: wrong handle list must be rejected before proof check.
    await assert.rejects(
      auction.write.finalize([
        ['0x0000000000000000000000000000000000000000000000000000000000000001'],
        checkSignaturesArgs.abiEncodedCleartexts,
        checkSignaturesArgs.decryptionProof,
      ]),
    );
    await auction.write.finalize([
      checkSignaturesArgs.handlesList,
      checkSignaturesArgs.abiEncodedCleartexts,
      checkSignaturesArgs.decryptionProof,
    ]);
    await auctionAsAlice.write.claimRefund();
    await assert.rejects(auctionAsAlice.write.claimRefund());
    const auctionAsIssuer = await viem.getContractAt('SealedLotAuction', auction.address, {
      client: { wallet: issuer },
    });
    await auctionAsIssuer.write.claimProceeds();
    await assert.rejects(auctionAsIssuer.write.claimProceeds());
  });

  void it('no bidders: closes unsold and issuer proceeds are zero', async function () {
    const { token, auction } = await setup(100n * USD);
    await closeAndFinalize(auction);
    assert.equal(await auction.read.sold(), false);
    const auctionAsIssuer = await viem.getContractAt('SealedLotAuction', auction.address, {
      client: { wallet: issuer },
    });
    await auctionAsIssuer.write.claimProceeds();
    assert.equal(await balanceOf(token, issuer), 0n);
  });
});
