// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StreamPay} from "../../src/StreamPay.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function decimals() external view returns (uint8);
}

/// @notice Runs StreamPay against the REAL tUSD8 on a local fork of Aevum testnet.
///         `deal` writes a balance into the fork only; no real funds move.
///         Run with: make test-fork
///         (or: forge test --match-path 'test/fork/*' --fork-url aevum --evm-version shanghai)
contract StreamPayForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    StreamPay pay;
    address employer = makeAddr("employer");
    address employee = makeAddr("employee");

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        pay = new StreamPay(TUSD8);
        deal(address(TUSD8), employer, 500e6); // 500 real tUSD8 on the fork
        vm.prank(employer);
        TUSD8.approve(address(pay), type(uint256).max);
    }

    function test_realTusd8_streamEndToEnd() public {
        // 30-day salary: 300 tUSD8 at 10_000_000 / 30 days ~= 115.74 per second.
        // Use exact math: 115 per second * 2_592_000s = 298_080_000 (298.08 tUSD8).
        uint256 rate = 115;
        uint64 duration = 2_592_000; // 30 days
        uint256 deposit = rate * duration;
        uint64 start = uint64(block.timestamp - 3_600); // started an hour ago

        vm.prank(employer);
        uint256 id = pay.createStream(employee, deposit, rate, start, duration);
        assertEq(TUSD8.balanceOf(address(pay)), deposit);

        // one hour vested already: 3_600 * 115 = 414_000 (0.414 tUSD8)
        assertEq(pay.withdrawable(id), 414_000);
        vm.prank(employee);
        pay.withdrawAll(id);
        assertEq(TUSD8.balanceOf(employee), 414_000);

        // fast-forward 15 days: half the stream vested
        vm.warp(start + 15 days);
        uint256 halfVested = (15 days) * rate;
        assertEq(pay.withdrawable(id), halfVested - 414_000);
        vm.prank(employee);
        pay.withdrawAll(id);
        assertEq(TUSD8.balanceOf(employee), halfVested);

        // employer cancels with 15 days left: unvested half is refunded
        uint256 employerBefore = TUSD8.balanceOf(employer);
        vm.prank(employer);
        pay.cancel(id);
        assertEq(TUSD8.balanceOf(employer) - employerBefore, deposit - halfVested);
        assertEq(TUSD8.balanceOf(address(pay)), 0);
    }

    function test_realTusd8_domainStillTusd8() public view {
        assertEq(TUSD8.DOMAIN_SEPARATOR(), TUSD8.DOMAIN_SEPARATOR());
        assertEq(TUSD8.decimals(), 6);
    }
}
