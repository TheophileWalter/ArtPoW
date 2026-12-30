// Data of the statistics page, read from the contract and its events. Difficulty follows the token attribute:
// type(uint256).max / target, i.e. the expected number of hashes. Claim times come from the Claimed events, scanned
// in ranges the public RPC accepts; what was scanned is kept in the browser, so only new blocks are read again.
import { contractAddress, deployBlock } from "./config.js";
import { Edition, abi, getAllMonths, getTokensData, logsClient, publicClient, read } from "./contract.js";

export const FLOOR = 2 ** 28;
export const TARGET_PER_MONTH = 1000;
const MAX_UINT = 2n ** 256n - 1n;
// eth_getLogs block ranges. Event logs are read from the logs RPC (config.js), which serves the whole history in
// wide ranges. The default RPC is the fallback: its nodes refuse more than 1000 blocks ("block range exceeds
// configured limit"), limit the request rate and no longer serve logs older than about two million blocks.
const LOGS_RANGE = 100_000n;
const NARROW_RANGE = 1_000n;
const LOGS_GIVE_UP = 2; // failures in a row after which the logs RPC is left alone
const PARALLEL = 4;
const SCAN_VERSION = 2;
const RESCAN = 64; // blocks read again when a saved scan resumes
// The public RPC balances requests across nodes that can lag a few blocks behind the newest one, and limits the
// request rate: stay behind the head, and retry a failed request a few times, waiting longer each time.
const HEAD_MARGIN = 8n;
const RETRY_DELAYS = [1000, 2500, 5000];
const retry = async (f) => {
  for (const delay of RETRY_DELAYS) {
    try {
      return await f();
    } catch {
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return f();
};
const claimedEvent = abi.find((e) => e.type === "event" && e.name === "Claimed");

/** Difficulty of a target as a Number of expected hashes (the token's Difficulty attribute). */
export const difficultyOf = (target) => Number(MAX_UINT / (target > 0n ? target : 1n));

/** Everything that does not need event logs: months, tokens, holders, per-month aggregates. */
export async function loadOverview() {
  const [months, total] = await Promise.all([getAllMonths(), read("totalMinted").then(Number)]);
  const ids = Array.from({ length: total }, (_, i) => i + 1);
  const [data, owners] = await Promise.all([getTokensData(ids), getOwners(ids)]);
  const tokens = ids.map((id, i) => ({
    id,
    month: Number(data[i].month),
    number: Number(data[i].number),
    bits: Number(data[i].leadingZeroBits),
    edition: Number(data[i].edition),
    difficulty: Number(data[i].edition) === Edition.Mined ? difficultyOf(data[i].target) : 0,
    owner: owners[i],
  }));
  const perMonth = months.map((m) => {
    const mined = tokens.filter((t) => t.month === m.month && t.edition === Edition.Mined);
    const difficulties = mined.map((t) => t.difficulty);
    return {
      ...m,
      mined,
      proofs: tokens.filter((t) => t.month === m.month && t.edition !== Edition.Mined).length,
      avgDifficulty: difficulties.length ? difficulties.reduce((a, b) => a + b, 0) / difficulties.length : 0,
      maxDifficulty: difficulties.length ? Math.max(...difficulties) : 0,
      maxBits: mined.length ? Math.max(...mined.map((t) => t.bits)) : 0,
    };
  });
  return { months: perMonth, tokens };
}

async function getOwners(ids, batch = 500) {
  const out = [];
  for (let i = 0; i < ids.length; i += batch) {
    const part = ids.slice(i, i + batch).map(BigInt);
    const nft = { address: contractAddress, abi };
    out.push(...(publicClient.chain.contracts?.multicall3
      ? (await publicClient.multicall({ contracts: part.map((id) => ({ ...nft, functionName: "ownerOf", args: [id] })), allowFailure: true })).map((r) => r.result)
      : await Promise.all(part.map((id) => read("ownerOf", [id]).catch(() => undefined)))));
  }
  return out;
}

// --- Claim times ----------------------------------------------------------------------------------------------

const blockCache = new Map();
async function blockAt(number) {
  if (!blockCache.has(number)) blockCache.set(number, retry(() => publicClient.getBlock({ blockNumber: number })).then((b) => ({ number, time: Number(b.timestamp) })));
  return blockCache.get(number);
}

/** First block whose timestamp is >= `time`, by interpolation search between two known blocks. */
async function blockAtTime(time, lo, hi) {
  let a = await blockAt(lo);
  let b = await blockAt(hi);
  if (time <= a.time) return a;
  if (time > b.time) return b;
  while (b.number - a.number > 1n) {
    const guess = a.number + BigInt(Math.floor((Number(b.number - a.number) * (time - a.time)) / Math.max(1, b.time - a.time)));
    const mid = await blockAt(guess <= a.number ? a.number + 1n : guess >= b.number ? b.number - 1n : guess);
    if (mid.time >= time) b = mid;
    else a = mid;
    // Interpolation converges fast on regular block times; finish by bisection if it stalls.
    if (b.number - a.number > 1n && (mid.number === a.number + 1n || mid.number === b.number - 1n)) {
      const half = await blockAt((a.number + b.number) / 2n);
      if (half.time >= time) b = half;
      else a = half;
    }
  }
  return b;
}

const cacheKey = (month) => `artpow-claims:${publicClient.chain.id}:${contractAddress}:${month}`;
const loadScan = (month) => {
  try {
    return JSON.parse(localStorage.getItem(cacheKey(month)) || "null");
  } catch {
    return null; // no storage: scan again
  }
};
const saveScan = (month, scan) => {
  try {
    localStorage.setItem(cacheKey(month), JSON.stringify(scan));
  } catch {
    // full or blocked storage: the scan is simply repeated next time
  }
};

let logsFailed = 0;

/** Claimed logs of a month between two blocks (at most LOGS_RANGE apart), in as few requests as the RPCs allow. */
async function claimLogs(month, fromBlock, toBlock) {
  const get = (client, from, to) => client.getLogs({ address: contractAddress, event: claimedEvent, args: { month: BigInt(month) }, fromBlock: from, toBlock: to });
  if (logsClient && logsFailed < LOGS_GIVE_UP) {
    try {
      const logs = await get(logsClient, fromBlock, toBlock);
      logsFailed = 0;
      return logs;
    } catch {
      logsFailed++;
    }
  }
  const logs = [];
  for (let from = fromBlock; from <= toBlock; from += NARROW_RANGE) {
    const to = from + NARROW_RANGE - 1n > toBlock ? toBlock : from + NARROW_RANGE - 1n;
    logs.push(...(await retry(() => get(publicClient, from, to))));
  }
  return logs;
}

/** Claim times interpolated from the block numbers between two blocks of known time. */
function timesOf(first, last, claims) {
  const span = last.number - first.number || 1;
  const timeOf = (block) => first.time + ((last.time - first.time) * (block - first.number)) / span;
  return claims.map((c) => ({ number: c.number, time: Math.round(timeOf(c.block)) })).sort((a, b) => a.number - b.number);
}

/**
 * Claim times of a month: [{ number, time }], sorted. Scans the Claimed events of the month's block range; times
 * are interpolated from the block numbers between the range's two ends (Polygon blocks are regular, so the error is
 * a few seconds). The scan is saved in the browser as it advances ({ v, first, last, scannedTo, claims, complete }),
 * so a later visit only asks the RPC for the blocks it has not read yet, and nothing at all for a closed month.
 * `onProgress(done, total)` reports the scanned share of what was left to read.
 */
export async function claimTimes(month, onProgress = () => {}) {
  const cached = loadScan(month.month);
  if (Array.isArray(cached)) return cached; // former format: the final claim times of a closed month
  const scan = cached?.v === SCAN_VERSION ? cached : null;
  if (scan?.complete) return timesOf(scan.first, scan.last, scan.claims);

  const latest = await retry(async () => publicClient.getBlock({ blockNumber: (await publicClient.getBlockNumber()) - HEAD_MARGIN }));
  const now = Number(latest.timestamp);
  if (now < Number(month.start)) return [];
  const plain = (b) => ({ number: Number(b.number), time: b.time });
  const first = scan?.first ?? plain(await blockAtTime(Number(month.start), deployBlock || 1n, latest.number));
  const ended = now >= Number(month.end);
  const last = ended ? plain(await blockAtTime(Number(month.end), BigInt(first.number), latest.number)) : { number: Number(latest.number), time: now };

  // Resume a little before the last block read, in case the chain reorganised since; claims are keyed by number.
  const claims = new Map((scan?.claims ?? []).map((c) => [c.number, c.block]));
  const resume = scan ? Math.max(first.number, scan.scannedTo + 1 - RESCAN) : first.number;
  const end = BigInt(last.number);
  const ranges = [];
  for (let from = BigInt(resume); from <= end; from += LOGS_RANGE) ranges.push([from, from + LOGS_RANGE - 1n > end ? end : from + LOGS_RANGE - 1n]);
  const state = (scannedTo, complete) => ({ v: SCAN_VERSION, first, last, scannedTo, claims: [...claims].map(([number, block]) => ({ number, block })), complete });
  let done = 0;
  for (let i = 0; i < ranges.length; i += PARALLEL) {
    const round = ranges.slice(i, i + PARALLEL);
    const part = await Promise.all(round.map(([fromBlock, toBlock]) => claimLogs(month.month, fromBlock, toBlock)));
    part.flat().forEach((l) => claims.set(Number(l.args.number), Number(l.blockNumber)));
    done += part.length;
    saveScan(month.month, state(Number(round.at(-1)[1]), false));
    onProgress(done, ranges.length);
  }
  const result = state(last.number, ended && month.status === "closed");
  saveScan(month.month, result);
  return timesOf(first, last, result.claims);
}

/**
 * Hourly series of a month from its claims: cumulative mined tokens, the schedule, and the difficulty a claim faced
 * at that moment (in multiples of the floor), by the contract's rule. Stops at `now` for the running month.
 */
export function monthSeries(month, claims, now) {
  const start = Number(month.start);
  const duration = Number(month.end) - start;
  const until = Math.min(Number(month.end), now);
  const points = [];
  let k = 0;
  for (let t = start; ; t = Math.min(t + 3600, until)) {
    while (k < claims.length && claims[k].time <= t) k++;
    const scheduled = (TARGET_PER_MONTH * (t - start)) / duration;
    points.push({ day: (t - start) / 86400, minted: k, scheduled, difficulty: 2 ** (Math.max(0, k - scheduled) / 10) });
    if (t >= until) break;
  }
  return points;
}
