"use client";

import { erc20Abi, streamPayAbi, txUrl } from "@aevum-kit/aevum";
import { readContract, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import Link from "next/link";
import { useCallback, useMemo, useState, type FormEvent } from "react";
import { isAddress, parseUnits, type Address } from "viem";
import { useAccount, useConfig, useReadContract, useReadContracts } from "wagmi";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { useToken } from "@/components/useToken";
import { short } from "@/lib/order";

const DAY = 86_400n;
const MONTH_SECONDS = 30n * DAY;

/** Human-readable rate, e.g. 30 tUSD8/month -> "0.000011 tUSD8/s". */
function fmtRate(rate: bigint, decimals: number): string {
  return `${(Number(rate) / 10 ** decimals).toFixed(6)} /s`;
}

function fmtAmount(value: bigint, decimals: number): string {
  return (Number(value) / 10 ** decimals).toFixed(3);
}

function fmtDate(ts: bigint): string {
  return new Date(Number(ts) * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function StreamRow({
  streamId,
  streamPay,
  chainId,
  token,
  viewer,
  onDone,
}: {
  streamId: bigint;
  streamPay: Address;
  chainId: number;
  token: { address: Address | undefined; decimals: number; symbol: string };
  viewer: Address;
  onDone: () => void;
}) {
  const config = useConfig();
  const { net } = useNetwork();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);

  const detail = useReadContracts({
    contracts: [
      { address: streamPay, abi: streamPayAbi, functionName: "streamOf", args: [streamId], chainId },
      { address: streamPay, abi: streamPayAbi, functionName: "vestedAmount", args: [streamId], chainId },
      { address: streamPay, abi: streamPayAbi, functionName: "withdrawable", args: [streamId], chainId },
    ],
    query: { refetchInterval: 10_000 },
  });
  const stream = detail.data?.[0]?.result as
    | { employer: Address; employee: Address; deposit: bigint; withdrawn: bigint; ratePerSecond: bigint; start: bigint; stop: bigint; cancelled: boolean }
    | undefined;
  const vested = (detail.data?.[1]?.result as bigint | undefined) ?? 0n;
  const withdrawable = (detail.data?.[2]?.result as bigint | undefined) ?? 0n;

  async function act(fn: "withdrawAll" | "cancel") {
    if (!stream) return;
    setError(null);
    setTxHash(null);
    setBusy(true);
    try {
      const { request } = await simulateContract(config, { account: viewer, address: streamPay, abi: streamPayAbi, functionName: fn, args: [streamId], chainId });
      const hash = await writeContract(config, request);
      setTxHash(hash);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing changed.");
      onDone();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  if (!stream) return null;
  const isEmployee = stream.employee.toLowerCase() === viewer.toLowerCase();
  const isEmployer = stream.employer.toLowerCase() === viewer.toLowerCase();
  const progress = stream.deposit > 0n ? Number((vested * 100n) / stream.deposit) : 0;

  return (
    <div className="card stack" style={{ padding: 16 }}>
      <div className="row-between">
        <strong>Stream #{streamId.toString()}</strong>
        <span className="mono" style={{ color: "var(--text-muted)" }}>
          {stream.cancelled ? "Cancelled" : progress >= 100 ? "Fully vested" : `${progress}% vested`}
        </span>
      </div>
      <dl className="kv" style={{ fontSize: 13 }}>
        <dt>Employer</dt>
        <dd>{short(stream.employer)}</dd>
        <dt>Employee</dt>
        <dd>{short(stream.employee)}</dd>
        <dt>Rate</dt>
        <dd>
          {fmtRate(stream.ratePerSecond, token.decimals)} {token.symbol} · total {fmtAmount(stream.deposit, token.decimals)} {token.symbol}
        </dd>
        <dt>Window</dt>
        <dd>
          {fmtDate(stream.start)} → {fmtDate(stream.stop)}
        </dd>
        <dt>Vested / withdrawn</dt>
        <dd>
          {fmtAmount(vested, token.decimals)} / {fmtAmount(stream.withdrawn, token.decimals)} {token.symbol}
        </dd>
        <dt>Withdrawable now</dt>
        <dd>
          <strong>{fmtAmount(withdrawable, token.decimals)} {token.symbol}</strong>
        </dd>
      </dl>
      {error && (
        <div className="notice bad" role="alert">
          <span>{error}</span>
        </div>
      )}
      {txHash && !error && (
        <div className="notice good" role="status">
          <span>
            Confirmed.{" "}
            {net.hasExplorer && (
              <a href={txUrl(txHash as `0x${string}`)} target="_blank" rel="noreferrer">
                View on explorer
              </a>
            )}
          </span>
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        {isEmployee && withdrawable > 0n && (
          <button type="button" className="btn" disabled={busy} onClick={() => act("withdrawAll")}>
            {busy ? "Check your wallet…" : `Withdraw ${fmtAmount(withdrawable, token.decimals)} ${token.symbol}`}
          </button>
        )}
        {isEmployer && !stream.cancelled && (
          <button type="button" className="btn warn" disabled={busy} onClick={() => act("cancel")}>
            {busy ? "Check your wallet…" : "Cancel stream"}
          </button>
        )}
      </div>
      <p className="fine">{isEmployer ? "Cancelling freezes vesting and refunds the unvested remainder to you." : "Withdraw any time — what has vested so far is yours."}</p>
    </div>
  );
}

export default function StreamsPage() {
  const { address, isConnected } = useAccount();
  const config = useConfig();
  const { net } = useNetwork();
  const appChain = net.chain;
  const streamPay = net.streamPay;
  const token = useToken();
  const onChain = isConnected && address !== undefined;

  const [employee, setEmployee] = useState("");
  const [monthly, setMonthly] = useState("30");
  const [days, setDays] = useState("30");
  const [startHoursAgo, setStartHoursAgo] = useState("0");
  const [phase, setPhase] = useState<"idle" | "working" | "done" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<bigint | null>(null);
  const [createTx, setCreateTx] = useState<string | null>(null);

  const myIncoming = useReadContract({
    address: streamPay,
    abi: streamPayAbi,
    functionName: "streamsOfEmployee",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(streamPay && address) },
  });
  const myOutgoing = useReadContract({
    address: streamPay,
    abi: streamPayAbi,
    functionName: "streamsOfEmployer",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(streamPay && address) },
  });
  const refetchLists = useCallback(() => {
    void myIncoming.refetch();
    void myOutgoing.refetch();
  }, [myIncoming, myOutgoing]);

  /** rate = monthly amount per second, rounded down; deposit = rate * duration exactly. */
  const plan = useMemo(() => {
    try {
      const monthlyAtomic = parseUnits(monthly || "0", token.decimals);
      const rate = monthlyAtomic / MONTH_SECONDS;
      const duration = BigInt(Math.max(1, Math.floor(Number(days) || 1))) * DAY;
      return { rate, duration, deposit: rate * duration, ok: rate > 0n };
    } catch {
      return { rate: 0n, duration: 0n, deposit: 0n, ok: false };
    }
  }, [monthly, days, token.decimals]);

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(token.address && address) },
  });
  const enoughBalance = balance.data === undefined || balance.data >= plan.deposit;

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (!address || !streamPay || !token.address) return;
    if (!isAddress(employee)) {
      setError("That employee address doesn't look valid.");
      setPhase("error");
      return;
    }
    if (!plan.ok) {
      setError("Enter a monthly amount and a duration greater than zero.");
      setPhase("error");
      return;
    }
    setError(null);
    setCreatedId(null);
    setCreateTx(null);
    setPhase("working");
    try {
      const start = BigInt(Math.floor(Date.now() / 1000) - Math.max(0, Number(startHoursAgo) || 0) * 3600);
      // 1. Approve exactly the deposit, never unlimited.
      const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, streamPay], chainId: appChain.id });
      if (allowance < plan.deposit) {
        const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [streamPay, plan.deposit], chainId: appChain.id });
        await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
      }
      // 2. Create the stream. Simulate first so a revert shows its reason before gas is spent.
      const { request } = await simulateContract(config, {
        account: address,
        address: streamPay,
        abi: streamPayAbi,
        functionName: "createStream",
        args: [employee as Address, plan.deposit, plan.rate, start, plan.duration],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      setCreateTx(hash);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      const nextId = await readContract(config, { address: streamPay, abi: streamPayAbi, functionName: "nextStreamId", chainId: appChain.id });
      setCreatedId(nextId - 1n);
      setPhase("done");
      refetchLists();
      void balance.refetch();
    } catch (err) {
      setError(explain(err));
      setPhase("error");
    }
  }

  const incoming = (myIncoming.data as bigint[] | undefined) ?? [];
  const outgoing = (myOutgoing.data as bigint[] | undefined) ?? [];
  const busy = phase === "working";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">StreamPay · StreamPay.sol</p>
          <h1>Salary streaming in tUSD8</h1>
          <p className="lede">
            Fund a stream once and your employee&apos;s pay vests every second. They withdraw whenever they want; you can cancel and the unvested
            remainder comes back to you.
          </p>
        </div>
      </div>

      {!streamPay && (
        <div className="notice warn" role="status">
          <strong>StreamPay isn&apos;t deployed on {net.label} yet.</strong>
          <span>
            Deploy it first — see the <Link href="/">Setup</Link> page — or switch network.
          </span>
        </div>
      )}

      <div className="row">
        <section className="card stack" aria-label="Create a stream" style={{ flex: "1 1 340px" }}>
          <h2>Start a stream</h2>
          <form onSubmit={onCreate} className="stack">
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14 }}>
              <span>Employee address</span>
              <input className="field" value={employee} onChange={(e) => setEmployee(e.target.value.trim())} placeholder="0x…" spellCheck={false} disabled={busy} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14 }}>
              <span>Monthly salary ({token.symbol})</span>
              <input className="field" value={monthly} onChange={(e) => setMonthly(e.target.value)} inputMode="decimal" disabled={busy} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14 }}>
              <span>Duration (days)</span>
              <input className="field" value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" disabled={busy} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 14 }}>
              <span>Started (hours ago, 0 = now)</span>
              <input className="field" value={startHoursAgo} onChange={(e) => setStartHoursAgo(e.target.value)} inputMode="numeric" disabled={busy} />
            </label>
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>Rate</dt>
              <dd>
                {plan.ok ? `${fmtRate(plan.rate, token.decimals)} ${token.symbol}` : "—"}
              </dd>
              <dt>Deposit (exact)</dt>
              <dd>
                {plan.ok ? `${fmtAmount(plan.deposit, token.decimals)} ${token.symbol}` : "—"}
              </dd>
              <dt>Your balance</dt>
              <dd>{balance.data !== undefined ? `${fmtAmount(balance.data, token.decimals)} ${token.symbol}` : "—"}</dd>
              <dt>StreamPay</dt>
              <dd>{streamPay ? short(streamPay) : "not deployed"}</dd>
            </dl>
            {!enoughBalance && (
              <div className="notice warn" role="status">
                <strong>Not enough {token.symbol}</strong>
                <span>
                  This stream needs {fmtAmount(plan.deposit, token.decimals)} {token.symbol}. See the <Link href="/">Setup</Link> page for how to get
                  test tokens.
                </span>
              </div>
            )}
            {error && (
              <div className="notice bad" role="alert">
                <strong>Couldn&apos;t create the stream</strong>
                <span>{error}</span>
              </div>
            )}
            {phase === "done" && createdId !== null && createTx && (
              <div className="notice good" role="status">
                <div className="row-between">
                  <strong>Stream #{createdId.toString()} created</strong>
                  {net.hasExplorer && (
                    <a href={txUrl(createTx as `0x${string}`)} target="_blank" rel="noreferrer">
                      Explorer
                    </a>
                  )}
                </div>
              </div>
            )}
            <button type="submit" className="btn big block" disabled={!onChain || !streamPay || busy || !plan.ok || !enoughBalance}>
              {!isConnected
                ? "Connect a wallet to stream"
                : !streamPay
                  ? "Deploy StreamPay first"
                  : busy
                    ? "Check your wallet…"
                    : `Approve & fund ${plan.ok ? fmtAmount(plan.deposit, token.decimals) : "—"} ${token.symbol}`}
            </button>
            <p className="fine">The approval is for the exact deposit, never unlimited. The deposit must equal rate × duration — no dust stays locked.</p>
          </form>
        </section>

        <section className="stack" aria-label="Your streams" style={{ flex: "1.3 1 420px" }}>
          <h2>Your streams</h2>
          {!isConnected && <p className="lede">Connect your wallet to see streams where you are the employer or the employee.</p>}
          {isConnected && incoming.length === 0 && outgoing.length === 0 && (
            <p className="lede">No streams yet. Start one above, or ask an employer to stream to {short(address ?? "")}.</p>
          )}
          {isConnected &&
            incoming.map((id) => (
              <StreamRow key={`in-${id}`} streamId={id} streamPay={streamPay!} chainId={appChain.id} token={token} viewer={address!} onDone={refetchLists} />
            ))}
          {isConnected &&
            outgoing
              .filter((id) => !incoming.includes(id))
              .map((id) => (
                <StreamRow key={`out-${id}`} streamId={id} streamPay={streamPay!} chainId={appChain.id} token={token} viewer={address!} onDone={refetchLists} />
              ))}
        </section>
      </div>
    </main>
  );
}
