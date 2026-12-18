export function ProductRatingSummary({
  summary,
}: {
  summary?: { averageRating: number; count: number };
}) {
  if (!summary || summary.count < 1) {
    return null;
  }
  const average = summary.averageRating.toFixed(1);
  return (
    <p>
      <span aria-label={`${average} out of 5 stars`}>{average} / 5</span> · {summary.count}{" "}
      {summary.count === 1 ? "review" : "reviews"}
    </p>
  );
}
