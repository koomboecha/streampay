/**
 * StreamPay payroll agent — the autonomous part of this project.
 *
 * A small payroll bot: it reads a payroll schedule (examples/payroll.json),
 * funds one salary stream per employee on StreamPay, and prints the on-chain
 * receipts. No human clicks "pay" every month — the schedule is the payday.
 *
 *   pnpm example payroll-agent            # uses examples/payroll.json
 *   PAYROLL_FILE=./my-payroll.json pnpm example payroll-agent
 *
 * Env (examples/.env): RPC_URL, STREAMPAY_ADDRESS, EMPLOYER_KEY.
 * The employer key must be a THROWAWAY TEST wallet (never a real-funds key).
 * On Aevum testnet the employer needs tQDAY for gas and tUSD8 to fund the
 * streams — both come from the faucet (see README).
 */
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, formatUnits, http, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevumTestnet, erc20Abi, streamPayAbi, TUSD8_ADDRESS, txUrl } from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

type PayrollEntry = { name: string; employee: Address; monthlyUsd: string; durationDays: number; startInPastSeconds: number };
type Payroll = { note: string; streams: PayrollEntry[] };

const { client, chain, rpcUrl } = await connect();
const streamPay = requiredAddress("STREAMPAY_ADDRESS");
const employer = createWalletClient({ account: privateKeyToAccount(requiredKey("EMPLOYER_KEY")), chain, transport: http(rpcUrl) });
const publicClient = client;

const payroll: Payroll = JSON.parse(readFileSync(process.env.PAYROLL_FILE ?? "./payroll.json", "utf8"));
const decimals = await publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "decimals" });
const token = await publicClient.readContract({ address: streamPay, abi: streamPayAbi, functionName: "token" });
if (token.toLowerCase() !== TUSD8_ADDRESS.toLowerCase()) throw new Error(`StreamPay token ${token} is not tUSD8`);

// Exact funding: deposit must equal rate * duration, so round the rate DOWN.
type Planned = PayrollEntry & { rate: bigint; duration: bigint; deposit: bigint; start: bigint };
const now = BigInt(Math.floor(Date.now() / 1000));
const planned: Planned[] = payroll.streams.map((s) => {
  const duration = BigInt(s.durationDays) * 86_400n;
  const monthly = parseUnits(s.monthlyUsd, decimals);
  const rate = monthly / duration; // rounds down; deposit = rate * duration
  return { ...s, rate, duration, deposit: rate * duration, start: now - BigInt(s.startInPastSeconds ?? 0) };
});
const total = planned.reduce((a, p) => a + p.deposit, 0n);
console.log(`Payroll agent: ${planned.length} streams, total ${formatUnits(total, decimals)} tUSD8`);
for (const p of planned) {
  console.log(`  ${p.name} ${p.employee}: ${formatUnits(p.deposit, decimals)} tUSD8 @ ${p.rate}/s for ${p.durationDays}d`);
}

const balance = await publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [employer.account.address] });
if (balance < total) throw new Error(`Employer holds ${formatUnits(balance, decimals)} tUSD8, needs ${formatUnits(total, decimals)}`);
const allowance = await publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "allowance", args: [employer.account.address, streamPay] });
if (allowance < total) {
  const hash = await employer.writeContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "approve", args: [streamPay, total], type: "legacy" });
  await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Approved ${formatUnits(total, decimals)} tUSD8: ${chain.id === aevumTestnet.id ? txUrl(hash) : hash}`);
}

for (const p of planned) {
  const hash = await employer.writeContract({
    address: streamPay, abi: streamPayAbi, functionName: "createStream",
    args: [p.employee, p.deposit, p.rate, p.start, p.duration], type: "legacy",
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const id = await publicClient.readContract({ address: streamPay, abi: streamPayAbi, functionName: "nextStreamId" }) - 1n;
  console.log(`Stream #${id} for ${p.name}: ${receipt.status} — ${chain.id === aevumTestnet.id ? txUrl(hash) : hash}`);
}
console.log("Payroll agent done.");
