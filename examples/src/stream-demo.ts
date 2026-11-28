/**
 * StreamPay end-to-end demo, one employee, one stream, on a live chain.
 *
 *   1. Employer creates a stream that started 1 hour ago (so pay is already vested).
 *   2. The script reads the vested / withdrawable amount on chain.
 *   3. Employee withdraws everything vested.
 *   4. Every step prints its explorer link.
 *
 *   pnpm example stream-demo
 *
 * Env (examples/.env): RPC_URL, STREAMPAY_ADDRESS, EMPLOYER_KEY, EMPLOYEE_KEY.
 * Both keys must be THROWAWAY TEST wallets (never keys that hold real funds).
 * On Aevum testnet the employer needs tQDAY for gas and tUSD8 to fund the
 * stream; the employee needs a little tQDAY for the withdraw gas.
 */
import { createWalletClient, formatUnits, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevumTestnet, erc20Abi, streamPayAbi, TUSD8_ADDRESS, txUrl } from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const streamPay = requiredAddress("STREAMPAY_ADDRESS");
const employer = createWalletClient({ account: privateKeyToAccount(requiredKey("EMPLOYER_KEY")), chain, transport: http(rpcUrl) });
const employee = createWalletClient({ account: privateKeyToAccount(requiredKey("EMPLOYEE_KEY")), chain, transport: http(rpcUrl) });

const decimals = await client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "decimals" });
const rate = 500n; // 0.0005 tUSD8 per second
const duration = 5_000n; // ~1.4 hours
const deposit = rate * duration; // 2.5 tUSD8, exact: deposit == rate * duration
const start = BigInt(Math.floor(Date.now() / 1000) - 3600); // started an hour ago

console.log(`Employer ${employer.account.address} funds a 2.5 tUSD8 stream for ${employee.account.address}`);
console.log(`  rate ${rate}/s, duration ${duration}s, start ${start} (1h ago)`);
const hash = await employer.writeContract({
  address: streamPay, abi: streamPayAbi, functionName: "createStream",
  args: [employee.account.address, deposit, rate, start, duration], type: "legacy",
});
let receipt = await client.waitForTransactionReceipt({ hash });
const streamId = (await client.readContract({ address: streamPay, abi: streamPayAbi, functionName: "nextStreamId" })) - 1n;
console.log(`Stream #${streamId} created: ${receipt.status} — ${chain.id === aevumTestnet.id ? txUrl(hash) : hash}`);

const vested = await client.readContract({ address: streamPay, abi: streamPayAbi, functionName: "vestedAmount", args: [streamId] });
const withdrawable = await client.readContract({ address: streamPay, abi: streamPayAbi, functionName: "withdrawable", args: [streamId] });
console.log(`Vested so far: ${formatUnits(vested, decimals)} tUSD8, withdrawable: ${formatUnits(withdrawable, decimals)} tUSD8`);

const wHash = await employee.writeContract({
  address: streamPay, abi: streamPayAbi, functionName: "withdrawAll", args: [streamId], type: "legacy",
});
receipt = await client.waitForTransactionReceipt({ hash: wHash });
console.log(`Employee withdrew ${formatUnits(withdrawable, decimals)} tUSD8: ${receipt.status} — ${chain.id === aevumTestnet.id ? txUrl(wHash) : wHash}`);

const balance = await client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [employee.account.address] });
console.log(`Employee tUSD8 balance now: ${formatUnits(balance, decimals)}`);
console.log("Demo done.");
