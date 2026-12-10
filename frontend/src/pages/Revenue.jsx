import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { Wallet, TrendingUp, TrendingDown, Clock, Truck, Lock } from "lucide-react";
import client from "../api/client";
import { apiError } from "../utils/role";

// Validated (scripts/validate_palette.js) for colour-blind separation and contrast, per mode
const SERIES = {
  light: { billed: "#1D4E9E", collected: "#0E9384" },
  dark: { billed: "#5A87D6", collected: "#1FA898" },
};
const kes = (n) => `KES ${Math.round(n || 0).toLocaleString()}`;
const short = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`);

function useDarkClass() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

function Tile({ icon: Icon, label, value, note, change }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5">
      <div className="flex items-center gap-2 text-sm text-gray-500"><Icon size={16} /> {label}</div>
      <div className="text-2xl font-semibold text-gray-900 mt-2 tabular-nums">{value}</div>
      <div className="text-xs text-gray-500 mt-1 flex items-center gap-1.5">
        {change != null && (
          <span className={`inline-flex items-center gap-0.5 font-medium ${change >= 0 ? "text-green-700" : "text-red-700"}`}>
            {change >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />} {change >= 0 ? "+" : ""}{change}%
          </span>
        )}
        {note}
      </div>
    </div>
  );
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white border border-gray-200 rounded-lg shadow-card px-3 py-2 text-xs">
      <div className="font-medium text-gray-900 mb-1">{label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-gray-700">
          <span className="w-2.5 h-2.5 rounded-sm" style={{ background: p.color }} />
          <span className="w-16">{p.name}</span>
          <span className="tabular-nums font-medium">{kes(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** The organization's money: owners, admins and managers only (the server enforces it too). */
export default function Revenue() {
  const [months, setMonths] = useState(6);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const dark = useDarkClass();
  const colors = SERIES[dark ? "dark" : "light"];

  useEffect(() => {
    setError("");
    client.get(`/dashboard/revenue/?months=${months}`)
      .then((r) => setData(r.data))
      .catch((err) => setError(apiError(err, "Couldn't load revenue")));
  }, [months]);

  if (error) {
    return (
      <div className="py-16 text-center">
        <Lock className="mx-auto text-gray-400 mb-3" />
        <p className="text-gray-700">{error}</p>
      </div>
    );
  }
  if (!data) return <div className="py-16 text-center text-sm text-gray-400">Loading…</div>;

  const t = data.this_month;
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900 mb-1">Revenue</h1>
          <p className="text-sm text-gray-500">Money earned from deliveries and collected through M-Pesa. Visible to owners, admins and managers only.</p>
        </div>
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
          {[3, 6, 12].map((m) => (
            <button key={m} onClick={() => setMonths(m)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium ${months === m ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-700"}`}>
              {m} months
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
        <Tile icon={Wallet} label="Billed this month" value={kes(t.billed)} change={t.billed_change}
          note={`${t.deliveries} deliveries`} />
        <Tile icon={TrendingUp} label="Collected this month" value={kes(t.collected)} change={t.collected_change}
          note="M-Pesa payments" />
        <Tile icon={Clock} label="Outstanding" value={kes(data.outstanding.amount)}
          note={`${data.outstanding.shipments} delivered, not paid`} />
        <Tile icon={Truck} label="In the pipeline" value={kes(data.pipeline.amount)}
          note={`${data.pipeline.shipments} shipments not yet delivered`} />
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-5 mb-6">
        <h2 className="font-semibold text-gray-900">Billed and collected by month</h2>
        <p className="text-xs text-gray-500 mb-4">Billed counts a delivery in the month it arrived; collected counts the month it was paid.</p>
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data.months} barGap={2} barCategoryGap="28%" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={dark ? "#23324D" : "#E5E7EB"} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
              <YAxis tickFormatter={short} tickLine={false} axisLine={false} width={44} tick={{ fontSize: 12 }} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: dark ? "rgba(255,255,255,0.04)" : "rgba(15,23,42,0.04)" }} />
              <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="billed" name="Billed" fill={colors.billed} radius={[4, 4, 0, 0]} maxBarSize={28} />
              <Bar dataKey="collected" name="Collected" fill={colors.collected} radius={[4, 4, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <table className="w-full text-sm mt-4">
          <thead>
            <tr className="text-left text-xs text-gray-500 border-b border-gray-200">
              <th className="py-2 font-medium">Month</th>
              <th className="py-2 font-medium text-right">Deliveries</th>
              <th className="py-2 font-medium text-right">Billed</th>
              <th className="py-2 font-medium text-right">Collected</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {[...data.months].reverse().map((m) => (
              <tr key={m.month} className="text-gray-700">
                <td className="py-2">{m.label}</td>
                <td className="py-2 text-right tabular-nums">{m.deliveries}</td>
                <td className="py-2 text-right tabular-nums">{kes(m.billed)}</td>
                <td className="py-2 text-right tabular-nums">{kes(m.collected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <h2 className="font-semibold text-gray-900 mb-3">Top customers</h2>
          {data.top_customers.length === 0 ? <p className="text-sm text-gray-500">No deliveries in this period.</p> : (
            <ul className="space-y-3 text-sm">
              {data.top_customers.map((c) => (
                <li key={c.customer} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-gray-900 truncate">{c.customer}</span>
                    <span className="text-xs text-gray-500">{c.deliveries} deliveries{c.unpaid > 0 && ` · ${kes(c.unpaid)} unpaid`}</span>
                  </span>
                  <span className="tabular-nums text-gray-900 font-medium">{kes(c.billed)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <h2 className="font-semibold text-gray-900 mb-3">Waiting for payment</h2>
          {data.oldest_unpaid.length === 0 ? <p className="text-sm text-gray-500">Every delivery is paid.</p> : (
            <ul className="space-y-3 text-sm">
              {data.oldest_unpaid.map((s) => (
                <li key={s.id} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <Link to="/shipments" className="block font-mono text-xs text-brand hover:underline">{s.tracking_code}</Link>
                    <span className="text-xs text-gray-500">{s.customer}{s.delivered_at && ` · delivered ${new Date(s.delivered_at).toLocaleDateString()}`}</span>
                  </span>
                  <span className="tabular-nums text-gray-900 font-medium">{kes(s.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <h2 className="font-semibold text-gray-900 mb-3">Recent M-Pesa payments</h2>
          {data.recent_payments.length === 0 ? <p className="text-sm text-gray-500">No payments received yet.</p> : (
            <ul className="space-y-3 text-sm">
              {data.recent_payments.map((p) => (
                <li key={p.receipt || p.tracking_code} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-gray-900 truncate">{p.customer || p.tracking_code}</span>
                    <span className="text-xs text-gray-500">{p.receipt} · {p.paid_at && new Date(p.paid_at).toLocaleDateString()}</span>
                  </span>
                  <span className="tabular-nums text-green-700 font-medium">{kes(p.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
