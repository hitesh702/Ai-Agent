
"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/lib/auth/actions";
import "./DashboardShell.css";

const NAV = [
  { href: "/dashboard", label: "Overview" },
  { href: "/dashboard/leads", label: "Leads" },
  { href: "/dashboard/calls", label: "Calls" },
  { href: "/dashboard/agents", label: "Agents" },
  { href: "/dashboard/knowledge", label: "Knowledge" },
  { href: "/dashboard/campaigns", label: "Campaigns" },
  { href: "/dashboard/appointments", label: "Appointments" },
  { href: "/dashboard/analytics", label: "Analytics" },
  { href: "/dashboard/settings", label: "Settings" },
  { href: "/dashboard/billing", label: "Billing" },
];

type Props = {
  userName: string;
  businessName: string;
  children: ReactNode;
};

export function DashboardShell({
  userName,
  businessName,
  children,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();

  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="dash">
      {/* Mobile Header */}
      <header className="dash-mobile-header">
        <Link
          href="/dashboard"
          className="dash-brand"
          onClick={closeMenu}
        >
          <span className="dash-brand-mark">C</span>
          <span>Smartcall</span>
        </Link>

        <button
          type="button"
          className="dash-menu-toggle"
          onClick={() => setMenuOpen((open) => !open)}
          aria-label={menuOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={menuOpen}
          aria-controls="dash-navigation"
        >
          {menuOpen ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          )}
        </button>
      </header>

      {/* Mobile backdrop */}
      {menuOpen && (
        <button
          type="button"
          className="dash-backdrop"
          onClick={closeMenu}
          aria-label="Close navigation menu"
        />
      )}

      {/* Sidebar */}
      <aside
        id="dash-navigation"
        className={`dash-sidebar ${menuOpen ? "is-open" : ""}`}
      >
        <Link
          href="/dashboard"
          className="dash-brand dash-desktop-brand"
          onClick={closeMenu}
        >
          <span className="dash-brand-mark">C</span>
          <span>Smartcall</span>
        </Link>

        <p className="dash-org">{businessName}</p>

        <nav className="dash-nav" aria-label="Dashboard navigation">
          {NAV.map((item) => {
            const isActive =
              item.href === "/dashboard"
                ? pathname === item.href
                : pathname === item.href ||
                  pathname.startsWith(`${item.href}/`);

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={closeMenu}
                aria-current={isActive ? "page" : undefined}
                className={`dash-nav-link ${
                  isActive ? "is-active" : ""
                }`}
              >
                {item.label}
                {isActive && (
                  <span className="dash-nav-indicator" />
                )}
              </Link>
            );
          })}
        </nav>

        <div className="dash-footer">
          <div className="dash-user">
            <strong>{userName}</strong>
            <span>{businessName}</span>
          </div>

          <form action={logoutAction}>
            <button type="submit" className="dash-logout">
              Log out
            </button>
          </form>
        </div>
      </aside>

      {/* Main content */}
      <main className="dash-main">{children}</main>
    </div>
  );
}
