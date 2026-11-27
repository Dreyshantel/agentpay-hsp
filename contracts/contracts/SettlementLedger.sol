// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SettlementLedger
/// @notice Permanent, public record of agent-to-agent payments settled through HSP.
///         The payment itself moves through HSP's Gateway (on whichever network
///         HSP's get_chain_config returns); this contract records the evidence on
///         HSK Chain so both agents and any third party can look it up.
/// @dev    Holds no funds and cannot move funds. Only authorized recorders (the
///         backend's ledger key) may write, and each HSP payment can be recorded once.
contract SettlementLedger is Ownable2Step {
    struct Receipt {
        bytes32 cartHash; // HSP cart_hash returned by prepare_payment
        bytes32 payerAgentId; // AgentRegistry id of the buying agent
        bytes32 payeeAgentId; // AgentRegistry id of the selling agent
        address payer; // wallet that signed the payment authorization
        address payee; // pay_to address in the HSP order
        address token; // token contract from get_chain_config
        uint256 amountRaw; // token_total_raw, in the token's smallest unit
        uint256 settlementChainId; // chain where HSP's Gateway broadcast the transfer
        bytes32 settlementTxHash; // payment.tx_signature from query_payment
        uint64 recordedAt;
    }

    /// @dev Key = keccak256(bytes(payment_request_id)) from HSP's create_order.
    mapping(bytes32 paymentKey => Receipt) private _receipts;
    mapping(address account => bool) public isRecorder;
    uint256 public receiptCount;

    event RecorderSet(address indexed account, bool allowed);
    event SettlementRecorded(
        bytes32 indexed paymentKey,
        bytes32 indexed payerAgentId,
        bytes32 indexed payeeAgentId,
        string paymentRequestId,
        bytes32 cartHash,
        uint256 settlementChainId,
        bytes32 settlementTxHash,
        uint256 amountRaw
    );

    error NotRecorder(address caller);
    error AlreadyRecorded(bytes32 paymentKey);
    error ReceiptNotFound(bytes32 paymentKey);
    error InvalidReceipt(string reason);

    constructor(address initialOwner) Ownable(initialOwner) {
        isRecorder[initialOwner] = true;
        emit RecorderSet(initialOwner, true);
    }

    function setRecorder(address account, bool allowed) external onlyOwner {
        isRecorder[account] = allowed;
        emit RecorderSet(account, allowed);
    }

    /// @notice Records one HSP settlement. Reverts if this payment was already recorded.
    function record(string calldata paymentRequestId, Receipt calldata receipt) external {
        if (!isRecorder[msg.sender]) revert NotRecorder(msg.sender);
        if (bytes(paymentRequestId).length == 0) revert InvalidReceipt("empty paymentRequestId");
        if (receipt.settlementTxHash == bytes32(0)) revert InvalidReceipt("empty tx hash");
        if (receipt.payee == address(0)) revert InvalidReceipt("empty payee");
        if (receipt.amountRaw == 0) revert InvalidReceipt("zero amount");

        bytes32 key = paymentKeyOf(paymentRequestId);
        if (_receipts[key].recordedAt != 0) revert AlreadyRecorded(key);

        Receipt memory stored = receipt;
        stored.recordedAt = uint64(block.timestamp);
        _receipts[key] = stored;
        receiptCount += 1;

        emit SettlementRecorded(
            key,
            receipt.payerAgentId,
            receipt.payeeAgentId,
            paymentRequestId,
            receipt.cartHash,
            receipt.settlementChainId,
            receipt.settlementTxHash,
            receipt.amountRaw
        );
    }

    function getReceipt(string calldata paymentRequestId) external view returns (Receipt memory) {
        bytes32 key = paymentKeyOf(paymentRequestId);
        Receipt memory receipt = _receipts[key];
        if (receipt.recordedAt == 0) revert ReceiptNotFound(key);
        return receipt;
    }

    function isRecorded(string calldata paymentRequestId) external view returns (bool) {
        return _receipts[paymentKeyOf(paymentRequestId)].recordedAt != 0;
    }

    function paymentKeyOf(string calldata paymentRequestId) public pure returns (bytes32) {
        return keccak256(bytes(paymentRequestId));
    }
}
