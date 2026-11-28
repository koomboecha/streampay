// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StreamPay} from "../src/StreamPay.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Unit tests for StreamPay against the local MockUSD8 (6 decimals, same as tUSD8).
contract StreamPayTest is Test {
    MockUSD8 token;
    StreamPay pay;
    address employer = makeAddr("employer");
    address employee = makeAddr("employee");

    uint256 constant RATE = 1_000; // 0.001 tUSD8 per second
    uint64 constant DURATION = 10_000; // 10,000s -> deposit 10_000_000 (10 tUSD8)
    uint256 constant DEPOSIT = RATE * DURATION;

    function setUp() public {
        vm.warp(1_700_000_000); // realistic "now" so start-in-the-past math works
        token = new MockUSD8();
        pay = new StreamPay(token);
        token.mint(employer, 1_000e6);
        vm.prank(employer);
        token.approve(address(pay), type(uint256).max);
    }

    function _create(uint64 start) internal returns (uint256) {
        vm.prank(employer);
        return pay.createStream(employee, DEPOSIT, RATE, start, DURATION);
    }

    function test_createStream_fundsAndStores() public {
        uint64 start = uint64(block.timestamp);
        uint256 id = _create(start);
        assertEq(id, 0);
        assertEq(pay.nextStreamId(), 1);
        StreamPay.Stream memory s = pay.streamOf(id);
        assertEq(s.employer, employer);
        assertEq(s.employee, employee);
        assertEq(s.deposit, DEPOSIT);
        assertEq(s.ratePerSecond, RATE);
        assertEq(s.start, start);
        assertEq(s.stop, start + DURATION);
        assertEq(token.balanceOf(address(pay)), DEPOSIT);
        assertEq(pay.streamsOfEmployee(employee).length, 1);
        assertEq(pay.streamsOfEmployer(employer).length, 1);
    }

    function test_vesting_math() public {
        uint64 start = uint64(block.timestamp);
        uint256 id = _create(start);
        assertEq(pay.vestedAmount(id), 0);
        vm.warp(start + 1_000);
        assertEq(pay.vestedAmount(id), 1_000 * RATE);
        assertEq(pay.withdrawable(id), 1_000 * RATE);
        vm.warp(start + DURATION);
        assertEq(pay.vestedAmount(id), DEPOSIT);
        vm.warp(start + DURATION + 1 days);
        assertEq(pay.vestedAmount(id), DEPOSIT); // capped, never exceeds deposit
    }

    function test_startInPast_vestsImmediately() public {
        uint64 start = uint64(block.timestamp - 3_600);
        uint256 id = _create(start);
        assertEq(pay.vestedAmount(id), 3_600 * RATE);
    }

    function test_withdraw_partialThenAll() public {
        uint64 start = uint64(block.timestamp);
        uint256 id = _create(start);
        vm.warp(start + 2_000);
        vm.prank(employee);
        pay.withdraw(id, 1_500 * RATE);
        assertEq(token.balanceOf(employee), 1_500 * RATE);
        assertEq(pay.withdrawable(id), 500 * RATE);
        vm.warp(start + DURATION);
        vm.prank(employee);
        pay.withdrawAll(id);
        assertEq(token.balanceOf(employee), DEPOSIT);
        assertEq(pay.withdrawable(id), 0);
    }

    function test_withdraw_reverts() public {
        uint64 start = uint64(block.timestamp);
        uint256 id = _create(start);
        vm.prank(employer);
        vm.expectRevert(abi.encodeWithSelector(StreamPay.NotEmployee.selector, id, employer));
        pay.withdraw(id, 1);
        vm.prank(employee);
        vm.expectRevert(abi.encodeWithSelector(StreamPay.NothingVested.selector, id));
        pay.withdraw(id, 1);
        vm.warp(start + 100);
        vm.prank(employee);
        vm.expectRevert(abi.encodeWithSelector(StreamPay.NothingVested.selector, id));
        pay.withdraw(id, 101 * RATE); // more than vested
    }

    function test_cancel_refundsUnvestedAndFreezes() public {
        uint64 start = uint64(block.timestamp);
        uint256 id = _create(start);
        vm.warp(start + 4_000); // 4 tUSD8 vested, 6 unvested
        uint256 employerBefore = token.balanceOf(employer);
        vm.prank(employer);
        pay.cancel(id);
        assertEq(token.balanceOf(employer) - employerBefore, 6_000 * RATE);
        // vesting frozen: even after the stop passes, only 4 tUSD8 is vested
        vm.warp(start + DURATION + 1 days);
        assertEq(pay.vestedAmount(id), 4_000 * RATE);
        vm.prank(employee);
        pay.withdrawAll(id);
        assertEq(token.balanceOf(employee), 4_000 * RATE);
        // contract holds nothing
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function test_cancel_reverts() public {
        uint256 id = _create(uint64(block.timestamp));
        vm.prank(employee);
        vm.expectRevert(abi.encodeWithSelector(StreamPay.NotEmployer.selector, id, employee));
        pay.cancel(id);
        vm.prank(employer);
        pay.cancel(id);
        vm.prank(employer);
        vm.expectRevert(abi.encodeWithSelector(StreamPay.AlreadyCancelled.selector, id));
        pay.cancel(id);
    }

    function test_create_reverts() public {
        vm.prank(employer);
        vm.expectRevert(StreamPay.ZeroAddress.selector);
        pay.createStream(address(0), DEPOSIT, RATE, uint64(block.timestamp), DURATION);
        vm.prank(employer);
        vm.expectRevert(StreamPay.ZeroAmount.selector);
        pay.createStream(employee, 0, RATE, uint64(block.timestamp), DURATION);
        vm.prank(employer);
        vm.expectRevert(StreamPay.ZeroRate.selector);
        pay.createStream(employee, DEPOSIT, 0, uint64(block.timestamp), DURATION);
        vm.prank(employer);
        vm.expectRevert(StreamPay.ZeroDuration.selector);
        pay.createStream(employee, DEPOSIT, RATE, uint64(block.timestamp), 0);
        vm.prank(employer);
        vm.expectRevert(
            abi.encodeWithSelector(StreamPay.FundingMismatch.selector, DEPOSIT + 1, DEPOSIT)
        );
        pay.createStream(employee, DEPOSIT + 1, RATE, uint64(block.timestamp), DURATION);
    }

    function test_twoStreamsIndependent() public {
        uint64 start = uint64(block.timestamp);
        uint256 a = _create(start);
        uint256 b = _create(start);
        assertEq(a, 0);
        assertEq(b, 1);
        vm.warp(start + 1_000);
        vm.prank(employee);
        pay.withdrawAll(a);
        assertEq(token.balanceOf(employee), 1_000 * RATE);
        assertEq(pay.withdrawable(b), 1_000 * RATE); // untouched
    }
}
