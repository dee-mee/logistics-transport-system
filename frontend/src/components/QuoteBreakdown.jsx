const money = (currency, amount) => `${currency} ${Math.round(amount).toLocaleString()}`;

/** The price and what it's made of, as returned by /orders/shipments/quote/. */
export default function QuoteBreakdown({ quote, compact = false }) {
  if (!quote) return null;
  const hours = Math.floor(quote.duration_minutes / 60);
  const mins = quote.duration_minutes % 60;
  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="px-4 py-3 flex items-end justify-between border-b">
        <div>
          <div className="text-xs text-gray-500">Total, VAT included</div>
          <div className="text-2xl font-bold text-gray-900">{money(quote.currency, quote.total)}</div>
        </div>
        <div className="text-right text-sm text-gray-600">
          {quote.distance_km} km by road
          <div className="text-xs text-gray-500">about {hours ? `${hours}h ${mins}m` : `${mins} min`} driving</div>
        </div>
      </div>
      {!compact && (
        <dl className="px-4 py-3 text-sm space-y-1.5">
          {quote.lines.map((line) => (
            <div key={line.label} className="flex justify-between gap-4">
              <dt className="text-gray-600">{line.label}</dt>
              <dd className="text-gray-900 tabular-nums">{money(quote.currency, line.amount)}</dd>
            </div>
          ))}
          {!quote.on_roads && (
            <p className="text-xs text-amber-700 pt-1">Distance estimated: road routing was unavailable. The price may be adjusted.</p>
          )}
        </dl>
      )}
    </div>
  );
}
