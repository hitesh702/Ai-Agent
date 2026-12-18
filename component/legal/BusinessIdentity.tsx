export const OWNERSHIP_STATEMENT =
  "Smartcall is owned and operated by Devesh Kumar, Sole Proprietor.";

export const BUSINESS_ADDRESS =
  "Near Dwarkadhish Temple, Ghanchiwara, Pindwara, Rajasthan – 307022, India";

export const BUSINESS_EMAIL = "info@smartcall.in";

export function OwnershipStatement({ className }: { className?: string }) {
  return <p className={className}>{OWNERSHIP_STATEMENT}</p>;
}
