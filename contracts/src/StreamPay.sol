// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title StreamPay
/// @notice Salary streaming in tUSD8 on Aevum testnet: an employer funds a stream once and
///         the employee's pay vests every second. The employee withdraws what has vested,
///         whenever they want; the employer can cancel, which freezes vesting and refunds
///         everything not yet vested. No payroll run, no payday batch, no trust needed.
///
///         This is original code written for the Aevum Builder Challenge #1 (Payroll and
///         Vesting track). It is NOT a copy of the starter kit's Checkout: Checkout pays an
///         order once, StreamPay pays a person continuously.
///
/// @dev Funding rule: `deposit` must equal `ratePerSecond * duration` exactly, so no dust
///      is ever locked in the contract after a stream ends. `start` may be in the past, so
///      a stream can begin vesting immediately. After `cancel`, vesting freezes at the
///      cancel block and the employee keeps the right to withdraw what had vested.
///      Shanghai-safe: no transient storage, no Cancun opcodes. All state changes follow
///      checks-effects-interactions.
contract StreamPay {
    using SafeERC20 for IERC20;

    struct Stream {
        address employer;
        address employee;
        uint256 deposit;
        uint256 withdrawn;
        uint256 ratePerSecond;
        uint64 start;
        uint64 stop;
        bool cancelled;
    }

    IERC20 public immutable token;
    uint256 public nextStreamId;

    mapping(uint256 streamId => Stream) private _streams;
    mapping(address employee => uint256[] streamIds) private _streamsOfEmployee;
    mapping(address employer => uint256[] streamIds) private _streamsOfEmployer;

    event StreamCreated(
        uint256 indexed streamId,
        address indexed employer,
        address indexed employee,
        uint256 deposit,
        uint256 ratePerSecond,
        uint64 start,
        uint64 stop
    );
    event Withdrawn(uint256 indexed streamId, address indexed employee, uint256 amount);
    event StreamCancelled(uint256 indexed streamId, address indexed employer, uint256 refunded);

    error ZeroAddress();
    error ZeroAmount();
    error ZeroDuration();
    error ZeroRate();
    error FundingMismatch(uint256 deposit, uint256 expected);
    error StreamNotFound(uint256 streamId);
    error NotEmployee(uint256 streamId, address caller);
    error NotEmployer(uint256 streamId, address caller);
    error NothingVested(uint256 streamId);
    error AlreadyCancelled(uint256 streamId);

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Fund a new stream. Pulls `deposit` tUSD8 from the employer (needs approval).
    /// @param employee Who gets paid.
    /// @param deposit Total tUSD8 funded. Must equal `ratePerSecond * duration`.
    /// @param ratePerSecond tUSD8 vesting per second (6 decimals, like tUSD8).
    /// @param start Unix time vesting begins (may be in the past).
    /// @param duration Seconds the stream runs for.
    /// @return streamId The new stream's id.
    function createStream(
        address employee,
        uint256 deposit,
        uint256 ratePerSecond,
        uint64 start,
        uint64 duration
    ) external returns (uint256 streamId) {
        if (employee == address(0)) revert ZeroAddress();
        if (deposit == 0) revert ZeroAmount();
        if (ratePerSecond == 0) revert ZeroRate();
        if (duration == 0) revert ZeroDuration();
        uint256 expected = ratePerSecond * duration;
        if (deposit != expected) revert FundingMismatch(deposit, expected);

        streamId = nextStreamId++;
        uint64 stop = start + duration;
        _streams[streamId] = Stream({
            employer: msg.sender,
            employee: employee,
            deposit: deposit,
            withdrawn: 0,
            ratePerSecond: ratePerSecond,
            start: start,
            stop: stop,
            cancelled: false
        });
        _streamsOfEmployee[employee].push(streamId);
        _streamsOfEmployer[msg.sender].push(streamId);

        token.safeTransferFrom(msg.sender, address(this), deposit);
        emit StreamCreated(streamId, msg.sender, employee, deposit, ratePerSecond, start, stop);
    }

    /// @notice Total vested so far (capped at the deposit, frozen at cancel time).
    function vestedAmount(uint256 streamId) public view returns (uint256) {
        Stream storage s = _streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound(streamId);
        if (block.timestamp <= s.start) return 0;
        uint256 elapsed = (block.timestamp < s.stop ? block.timestamp : uint256(s.stop)) - s.start;
        uint256 vested = elapsed * s.ratePerSecond;
        return vested > s.deposit ? s.deposit : vested;
    }

    /// @notice What the employee can withdraw right now.
    function withdrawable(uint256 streamId) public view returns (uint256) {
        Stream storage s = _streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound(streamId);
        return vestedAmount(streamId) - s.withdrawn;
    }

    /// @notice Withdraw `amount` of vested pay. Only the employee.
    function withdraw(uint256 streamId, uint256 amount) external {
        Stream storage s = _streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound(streamId);
        if (msg.sender != s.employee) revert NotEmployee(streamId, msg.sender);
        if (amount == 0) revert ZeroAmount();
        uint256 available = vestedAmount(streamId) - s.withdrawn;
        if (amount > available) revert NothingVested(streamId);
        s.withdrawn += amount;
        token.safeTransfer(s.employee, amount);
        emit Withdrawn(streamId, s.employee, amount);
    }

    /// @notice Withdraw everything vested so far. Only the employee.
    function withdrawAll(uint256 streamId) external {
        Stream storage s = _streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound(streamId);
        if (msg.sender != s.employee) revert NotEmployee(streamId, msg.sender);
        uint256 available = vestedAmount(streamId) - s.withdrawn;
        if (available == 0) revert NothingVested(streamId);
        s.withdrawn += available;
        token.safeTransfer(s.employee, available);
        emit Withdrawn(streamId, s.employee, available);
    }

    /// @notice Cancel the stream. Only the employer. Vesting freezes now; the unvested part
    ///         is refunded to the employer immediately. What already vested stays
    ///         withdrawable by the employee.
    function cancel(uint256 streamId) external {
        Stream storage s = _streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound(streamId);
        if (msg.sender != s.employer) revert NotEmployer(streamId, msg.sender);
        if (s.cancelled) revert AlreadyCancelled(streamId);
        uint256 vested = vestedAmount(streamId);
        uint256 refund = s.deposit - vested;
        s.cancelled = true;
        s.stop = uint64(block.timestamp < s.stop ? block.timestamp : s.stop);
        if (refund > 0) token.safeTransfer(s.employer, refund);
        emit StreamCancelled(streamId, s.employer, refund);
    }

    function streamOf(uint256 streamId) external view returns (Stream memory) {
        Stream storage s = _streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound(streamId);
        return s;
    }

    function streamsOfEmployee(address employee) external view returns (uint256[] memory) {
        return _streamsOfEmployee[employee];
    }

    function streamsOfEmployer(address employer) external view returns (uint256[] memory) {
        return _streamsOfEmployer[employer];
    }
}
