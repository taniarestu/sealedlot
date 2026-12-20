// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint32, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984Minimal, IERC7984ReceiverMinimal} from "./interfaces/IERC7984Minimal.sol";

/// @title SealedLotAuction — confidential Vickrey (second-price) auction.
/// @notice One lot (e.g. a tokenized treasury/RWA lot) is auctioned for a
/// confidential ERC-7984 stablecoin. Bids are escrowed encrypted via
/// `confidentialTransferAndCall`; nobody — not the issuer, not other
/// bidders, not chain observers — can read a bid. At close the contract
/// computes the highest and second-highest bids under FHE and makes ONLY a
/// packed outcome publicly decryptable:
///
///     outcome = clearingPrice << 16 | winnerIndex << 1 | sold
///
/// where clearingPrice = max(secondHighestBid, reservePrice). Anyone can
/// fetch the public decryption + KMS proof from the Zama relayer and call
/// `finalize`; the contract verifies the proof with `FHE.checkSignatures`,
/// so the winner and clearing price cannot be forged. Individual bids are
/// never made publicly decryptable, before or after settlement.
///
/// Who can decrypt what:
/// - A bidder: only their own bid (ACL granted at bid time).
/// - The auditor (optional, set by issuer): only the total escrow aggregate.
/// - Everyone, after close: winner identity + clearing price + sold flag.
/// - Nobody: any individual losing bid, or the winner's actual bid.
contract SealedLotAuction is ZamaMultiChainConfig, IERC7984ReceiverMinimal {
    uint256 public constant MAX_BIDDERS = 16;

    IERC7984Minimal public immutable paymentToken;
    address public immutable issuer;
    uint64 public immutable reservePrice;
    uint64 public immutable biddingEnd;
    string public metadataURI;

    address public auditor;
    address[] private _bidders;
    mapping(address => uint256) private _bidderIndexPlusOne;
    mapping(address => euint64) private _bids;
    euint64 private _totalEscrow;

    bool public closed;
    bool public finalized;
    euint128 private _outcome;
    euint64 private _clearingPriceEnc;

    bool public sold;
    address public winner;
    uint64 public clearingPrice;
    address public lotOwner;

    mapping(address => bool) public refundClaimed;
    bool public proceedsClaimed;

    event BidSealed(address indexed bidder, uint256 bidderIndex, bool isTopUp);
    event AuditorSet(address indexed auditor);
    event AuctionClosed(uint256 bidderCount);
    event AuctionFinalized(address indexed winner, uint64 clearingPrice, bool sold);
    event RefundClaimed(address indexed bidder);
    event ProceedsClaimed(address indexed issuer);

    error NotToken();
    error BiddingOver();
    error BiddingStillOpen();
    error IssuerCannotBid();
    error TooManyBidders();
    error AlreadyClosed();
    error NotClosed();
    error AlreadyFinalized();
    error NotFinalized();
    error InvalidOutcomeProof();
    error NotIssuer();
    error AlreadyClaimed();
    error NoBid();

    constructor(
        address paymentToken_,
        address issuer_,
        uint64 reservePrice_,
        uint64 biddingEnd_,
        string memory metadataURI_
    ) {
        paymentToken = IERC7984Minimal(paymentToken_);
        issuer = issuer_;
        reservePrice = reservePrice_;
        biddingEnd = biddingEnd_;
        metadataURI = metadataURI_;
    }

    // ------------------------------------------------------------------ bids

    /// @notice ERC-7984 receiver callback: the bid is the amount actually
    /// escrowed (transfers cap silently at balance, so this handle — not the
    /// requested input — is the true bid). Repeat bids top up the same entry.
    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata
    ) external returns (ebool) {
        if (msg.sender != address(paymentToken)) revert NotToken();
        if (block.timestamp >= biddingEnd) revert BiddingOver();
        if (from == issuer) revert IssuerCannotBid();

        bool isTopUp = _bidderIndexPlusOne[from] != 0;
        if (!isTopUp) {
            if (_bidders.length >= MAX_BIDDERS) revert TooManyBidders();
            _bidders.push(from);
            _bidderIndexPlusOne[from] = _bidders.length;
        }

        _bids[from] = isTopUp ? FHE.add(_bids[from], amount) : amount;
        FHE.allowThis(_bids[from]);
        FHE.allow(_bids[from], from); // bidder — and only the bidder — can read their bid

        _totalEscrow = FHE.isInitialized(_totalEscrow) ? FHE.add(_totalEscrow, amount) : amount;
        FHE.allowThis(_totalEscrow);

        emit BidSealed(from, _bidderIndexPlusOne[from] - 1, isTopUp);
        ebool accepted = FHE.asEbool(true);
        // The token must be ACL-allowed to use the returned ebool, or the
        // real ERC-7984 token reverts ACLNotAllowed (found live 2026-12-19).
        FHE.allowTransient(accepted, msg.sender);
        return accepted;
    }

    function setAuditor(address auditor_) external {
        if (msg.sender != issuer) revert NotIssuer();
        if (closed) revert AlreadyClosed();
        auditor = auditor_;
        emit AuditorSet(auditor_);
    }

    // ----------------------------------------------------------------- close

    /// @notice Compute top-2 bids under FHE and publish the packed outcome
    /// handle for public decryption. Callable by anyone after bidding ends.
    function close() external {
        if (block.timestamp < biddingEnd) revert BiddingStillOpen();
        if (closed) revert AlreadyClosed();
        closed = true;

        euint64 top1 = FHE.asEuint64(0);
        euint64 top2 = FHE.asEuint64(0);
        euint32 winnerIndex = FHE.asEuint32(0);

        for (uint256 i = 0; i < _bidders.length; i++) {
            euint64 bid = _bids[_bidders[i]];
            ebool isNewTop = FHE.gt(bid, top1); // strict: earliest bidder wins ties
            top2 = FHE.select(isNewTop, top1, FHE.max(top2, bid));
            winnerIndex = FHE.select(isNewTop, FHE.asEuint32(uint32(i)), winnerIndex);
            top1 = FHE.max(top1, bid);
        }

        euint64 reserve = FHE.asEuint64(reservePrice);
        ebool soldEnc = FHE.and(FHE.ge(top1, reserve), FHE.asEbool(_bidders.length > 0));
        _clearingPriceEnc = FHE.max(top2, reserve);
        FHE.allowThis(_clearingPriceEnc);

        _outcome = FHE.add(
            FHE.add(FHE.mul(FHE.asEuint128(_clearingPriceEnc), uint128(1 << 16)), FHE.mul(FHE.asEuint128(winnerIndex), uint128(2))),
            FHE.select(soldEnc, FHE.asEuint128(1), FHE.asEuint128(0))
        );
        FHE.allowThis(_outcome);
        FHE.makePubliclyDecryptable(_outcome);

        if (auditor != address(0) && FHE.isInitialized(_totalEscrow)) {
            FHE.allow(_totalEscrow, auditor); // aggregate only, never individual bids
        }

        emit AuctionClosed(_bidders.length);
    }

    /// @notice Verify the relayer's public decryption of the outcome handle
    /// and record winner / clearing price / sold. Callable by anyone.
    function finalize(
        bytes32[] calldata handlesList,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        if (!closed) revert NotClosed();
        if (finalized) revert AlreadyFinalized();
        if (handlesList.length != 1 || handlesList[0] != euint128.unwrap(_outcome)) {
            revert InvalidOutcomeProof();
        }
        FHE.checkSignatures(handlesList, abiEncodedCleartexts, decryptionProof);

        uint128 clear = abi.decode(abiEncodedCleartexts, (uint128));
        sold = (clear & 1) == 1;
        uint256 winnerIndex = (clear >> 1) & 0x7fff;
        clearingPrice = uint64(clear >> 16);
        winner = sold ? _bidders[winnerIndex] : address(0);
        lotOwner = winner;
        finalized = true;

        emit AuctionFinalized(winner, clearingPrice, sold);
    }

    // ------------------------------------------------------------ settlement

    /// @notice Losers reclaim their full bid; the winner reclaims
    /// bid − clearingPrice. Amounts move encrypted; the claimer can decrypt
    /// their own refund handle off-chain via the token balance.
    function claimRefund() external {
        if (!finalized) revert NotFinalized();
        if (_bidderIndexPlusOne[msg.sender] == 0) revert NoBid();
        if (refundClaimed[msg.sender]) revert AlreadyClaimed();
        refundClaimed[msg.sender] = true;

        euint64 refund = (sold && msg.sender == winner)
            ? FHE.sub(_bids[msg.sender], _clearingPriceEnc)
            : _bids[msg.sender];
        FHE.allowThis(refund);
        FHE.allow(refund, msg.sender);
        FHE.allowTransient(refund, address(paymentToken));
        paymentToken.confidentialTransfer(msg.sender, refund);

        emit RefundClaimed(msg.sender);
    }

    /// @notice Issuer collects the clearing price (encrypted), or nothing
    /// when the lot did not sell.
    function claimProceeds() external {
        if (msg.sender != issuer) revert NotIssuer();
        if (!finalized) revert NotFinalized();
        if (proceedsClaimed) revert AlreadyClaimed();
        proceedsClaimed = true;

        euint64 amount = sold ? _clearingPriceEnc : FHE.asEuint64(0);
        FHE.allowThis(amount);
        FHE.allow(amount, issuer);
        FHE.allowTransient(amount, address(paymentToken));
        paymentToken.confidentialTransfer(issuer, amount);

        emit ProceedsClaimed(issuer);
    }

    // ----------------------------------------------------------------- views

    function bidderCount() external view returns (uint256) {
        return _bidders.length;
    }

    function bidderAt(uint256 index) external view returns (address) {
        return _bidders[index];
    }

    /// @notice Handle of a bidder's sealed bid. Only that bidder holds ACL.
    function bidHandleOf(address bidder) external view returns (euint64) {
        return _bids[bidder];
    }

    /// @notice Aggregate escrow handle; ACL: this contract + auditor (at close).
    function totalEscrowHandle() external view returns (euint64) {
        return _totalEscrow;
    }

    /// @notice Packed outcome handle, publicly decryptable after close.
    function outcomeHandle() external view returns (euint128) {
        return _outcome;
    }
}
