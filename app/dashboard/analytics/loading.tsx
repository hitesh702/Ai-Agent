import "../campaigns/campaigns.css";

export default function AnalyticsLoading() {
  return (
    <section className="dash-panel" aria-busy="true">
      <p className="campaign-muted">Loading analytics…</p>
      <div className="campaign-skeleton" />
      <div className="campaign-skeleton" />
      <div className="campaign-skeleton" />
    </section>
  );
}
