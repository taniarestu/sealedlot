// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title Minimal ERC-7984 surface used by SealedLot.
/// @notice Defined locally instead of depending on
/// openzeppelin confidential-contracts, whose current release pins
/// fhevm solidity 0.11.1 while the official Zama Hardhat template ships
/// 0.14.9. Signatures match ERC-7984 / OpenZeppelin Confidential Contracts,
/// so the official BSC-testnet cUSDCMock wrapper satisfies this interface.
interface IERC7984Minimal {
    function confidentialBalanceOf(address account) external view returns (euint64);

    /// @notice Transfer an existing encrypted amount. Caller must be ACL-allowed
    /// for `amount`. Returns the amount actually moved (silently capped at the
    /// sender balance, per ERC-7984 semantics).
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);

    /// @notice Transfer an encrypted input and invoke the receiver callback.
    function confidentialTransferAndCall(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof,
        bytes calldata data
    ) external returns (euint64 transferred);
}

/// @notice ERC-7984 receiver callback (IERC7984Receiver).
interface IERC7984ReceiverMinimal {
    function onConfidentialTransferReceived(
        address operator,
        address from,
        euint64 amount,
        bytes calldata data
    ) external returns (ebool);
}
