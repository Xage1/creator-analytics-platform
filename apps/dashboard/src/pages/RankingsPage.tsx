import { useEffect, useState } from "react";
import { AlertCircle, Loader2, RefreshCw, TrendingUp } from "lucide-react";
import api from "../lib/api";

type Period = "DAILY" | "WEEKLY" | "MONTHLY";
type SortBy = "growthRate" | "followerGrowth";

interface Platform {
  id: string;
  name: string;
  isActive: boolean;
  supportsFollowers: boolean;
}

interface Ranking {
  rank: number;
  creatorId: string;
  username: string | null;
  displayName: string | null;
  platformName: string;
  baselineFollowers: string;
  currentFollowers: string;
  followerGrowth: string;
  growthPercent: string | null;
  baselineCapturedAt: string;
  currentCapturedAt: string;
}

interface RankingResponse {
  data: Ranking[];
  window: {
    period: Period;
    periodStart: string;
    periodEnd: string;
    maxSnapshotAgeHours: number;
    sortBy: SortBy;
    limit: number;
  };
}

function formatCount(value: string) {
  return BigInt(value).toLocaleString();
}

function formatRate(value: string | null) {
  if (value === null) return "—";
  const rate = Number(value);
  if (rate > 0 && rate < 0.01) return "<0.01%";
  return `${rate.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}

function formatDate(value: string) {
  return new Date(value).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export default function RankingsPage() {
  const [period, setPeriod] = useState<Period>("WEEKLY");
  const [sortBy, setSortBy] = useState<SortBy>("growthRate");
  const [platformId, setPlatformId] = useState("");
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [platformError, setPlatformError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [ranking, setRanking] = useState<RankingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api.get<{ data: Platform[] }>("/platforms", { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setPlatforms(data.data.filter((platform) => platform.isActive && platform.supportsFollowers));
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setPlatformError(
          failure instanceof Error ? failure.message : "Unable to load platform filters.",
        );
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setRanking(null);
    api.get<RankingResponse>("/rankings/trending", {
      signal: controller.signal,
      params: { period, sortBy, ...(platformId ? { platformId } : {}), limit: 50 },
    }).then(({ data }) => {
      if (!controller.signal.aborted) setRanking(data);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(
        failure instanceof Error ? failure.message : "Unable to load rankings.",
      );
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [period, sortBy, platformId, refresh]);

  const inputClass = "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-200 focus:border-indigo-500 focus:outline-none";
  const rows = ranking?.data ?? [];

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Trending creators</h2>
          <p className="mt-2 text-sm text-slate-400">Compare positive follower growth over a rolling period using recorded account snapshots.</p>
        </div>
        <button type="button" onClick={() => setRefresh(value => value + 1)} disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50">
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} /> Refresh rankings
        </button>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-2 text-xs font-medium text-slate-400">
            <span>Period</span>
            <select className={inputClass} value={period} onChange={event => setPeriod(event.target.value as Period)}>
              <option value="DAILY">Last 24 hours</option>
              <option value="WEEKLY">Last 7 days</option>
              <option value="MONTHLY">Last 30 days</option>
            </select>
          </label>
          <label className="space-y-2 text-xs font-medium text-slate-400">
            <span>Rank by</span>
            <select className={inputClass} value={sortBy} onChange={event => setSortBy(event.target.value as SortBy)}>
              <option value="growthRate">Percentage growth</option>
              <option value="followerGrowth">Followers gained</option>
            </select>
          </label>
          <label className="space-y-2 text-xs font-medium text-slate-400">
            <span>Platform</span>
            <select className={inputClass} value={platformId} onChange={event => setPlatformId(event.target.value)}>
              <option value="">All platforms</option>
              {platforms.map(platform => <option key={platform.id} value={platform.id}>{platform.name}</option>)}
            </select>
          </label>
        </div>
        {platformError && <p className="mt-3 text-xs text-amber-300" role="status">Platform filters unavailable. All-platform rankings are still available.</p>}
        {sortBy === "growthRate" && <p className="mt-3 text-xs text-slate-500">Accounts with a zero starting follower count cannot be ranked by percentage; use followers gained instead.</p>}
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div>
            <h3 className="font-semibold text-white">Leaderboard</h3>
            {ranking && <p className="mt-1 text-xs text-slate-400">{formatDate(ranking.window.periodStart)} – {formatDate(ranking.window.periodEnd)}</p>}
          </div>
          {ranking && <span className="text-xs text-slate-400">{rows.length} ranked account{rows.length === 1 ? "" : "s"} · up to {ranking.window.limit}</span>}
        </div>

        {loading ? (
          <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-slate-400" role="status"><Loader2 className="animate-spin text-indigo-400" size={22} /> Loading rankings…</div>
        ) : error ? (
          <div className="flex min-h-48 flex-col items-center justify-center gap-3 p-5 text-center" role="alert">
            <AlertCircle className="text-red-400" size={24} />
            <p className="text-sm text-red-300">{error}</p>
            <button type="button" className="text-sm font-medium text-indigo-300 hover:text-white" onClick={() => setRefresh(value => value + 1)}>Try again</button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex min-h-64 flex-col items-center justify-center gap-3 p-6 text-center">
            <TrendingUp size={30} className="text-slate-500" />
            <p className="font-medium text-white">No qualifying growth yet</p>
            <p className="max-w-md text-sm text-slate-400">A creator needs positive follower growth with real account snapshots close to both ends of the selected period. Try a different period or platform.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="border-b border-slate-800 text-xs text-slate-400">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">Rank</th>
                  <th scope="col" className="px-4 py-3 font-medium">Creator</th>
                  <th scope="col" className="px-4 py-3 font-medium text-right">Starting followers</th>
                  <th scope="col" className="px-4 py-3 font-medium text-right">Latest followers</th>
                  <th scope="col" className="px-4 py-3 font-medium text-right">Gained</th>
                  <th scope="col" className="px-5 py-3 font-medium text-right">Growth</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {rows.map(row => (
                  <tr key={row.creatorId} className="hover:bg-slate-800/30">
                    <td className="px-5 py-4 font-semibold text-indigo-300">{row.rank}</td>
                    <td className="px-4 py-4">
                      <p className="font-medium text-white">{row.displayName || row.username || "Unnamed creator"}</p>
                      <p className="mt-1 text-xs text-slate-400">{row.platformName}{row.username && row.displayName ? ` · @${row.username}` : ""}</p>
                    </td>
                    <td className="px-4 py-4 text-right text-slate-200 tabular-nums">
                      {formatCount(row.baselineFollowers)}
                      <p className="mt-1 text-xs text-slate-500">{formatDate(row.baselineCapturedAt)}</p>
                    </td>
                    <td className="px-4 py-4 text-right text-slate-200 tabular-nums">
                      {formatCount(row.currentFollowers)}
                      <p className="mt-1 text-xs text-slate-500">{formatDate(row.currentCapturedAt)}</p>
                    </td>
                    <td className="px-4 py-4 text-right font-medium text-emerald-300 tabular-nums">+{formatCount(row.followerGrowth)}</td>
                    <td className="px-5 py-4 text-right font-medium text-emerald-300 tabular-nums">{formatRate(row.growthPercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {ranking && <p className="border-t border-slate-800 px-5 py-3 text-xs text-slate-500">Only active accounts with actual follower measurements within {ranking.window.maxSnapshotAgeHours} hours of each boundary qualify. Rankings are calculated on request, not estimated.</p>}
      </div>
    </section>
  );
}
