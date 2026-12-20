// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984ReceiverMinimal} from "../interfaces/IERC7984Minimal.sol";

/// @title MockConfidentialToken — LOCAL TEST ONLY.
/// @notice Minimal ERC-7984-like token so SealedLot can be tested end to end
/// on the Hardhat FHEVM mock. On BSC testnet SealedLot settles in Zama's
/// official cUSDCMock wrapper instead; never deploy this mock as a real asset.
/// @dev Mirrors ERC-7984 semantics that matter here: encrypted balances,
/// transfers silently capped at the sender balance, the actually-moved
/// amount is what the receiver callback sees.
contract MockConfidentialToken is ZamaMultiChainConfig {
    mapping(address => euint64) private _balances;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 amount);

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    /// @notice Test faucet: mint an encrypted amount to `to`.
    function mint(address to, externalEuint64 encryptedAmount, bytes calldata inputProof) external {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        _credit(to, amount);
        emit ConfidentialTransfer(address(0), to, amount);
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred) {
        transferred = _move(msg.sender, to, amount);
    }

    function confidentialTransferAndCall(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof,
        bytes calldata data
    ) external returns (euint64 transferred) {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        transferred = _move(msg.sender, to, amount);
        // Let the receiver compute on the amount it actually received.
        FHE.allowTransient(transferred, to);
        ebool accepted = IERC7984ReceiverMinimal(to).onConfidentialTransferReceived(
            msg.sender,
            msg.sender,
            transferred,
            data
        );
        // Mirror the real ERC-7984 token: it must be ACL-allowed to use the
        // returned ebool (live cUSDCMock reverts ACLNotAllowed otherwise,
        // verified on BSC testnet 2026-12-19). SealedLot always accepts.
        transferred = FHE.select(accepted, transferred, FHE.asEuint64(0));
    }

    function _move(address from, address to, euint64 amount) internal returns (euint64 transferred) {
        euint64 balance = _balances[from];
        transferred = FHE.isInitialized(balance) ? FHE.min(amount, balance) : FHE.asEuint64(0);
        if (FHE.isInitialized(balance)) {
            _balances[from] = FHE.sub(balance, transferred);
            FHE.allowThis(_balances[from]);
            FHE.allow(_balances[from], from);
        }
        _credit(to, transferred);
        FHE.allowThis(transferred);
        FHE.allow(transferred, from);
        FHE.allow(transferred, to);
        emit ConfidentialTransfer(from, to, transferred);
    }

    function _credit(address to, euint64 amount) internal {
        _balances[to] = FHE.isInitialized(_balances[to]) ? FHE.add(_balances[to], amount) : amount;
        FHE.allowThis(_balances[to]);
        FHE.allow(_balances[to], to);
    }
}
