'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/today', label: 'النهارده', icon: 'M4 11 12 4l8 7v9h-5v-6H9v6H4Z' },
  { href: '/customers', label: 'العملاء', icon: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 10a7 7 0 0 1 14 0M17 4a4 4 0 0 1 0 7m2 3a7 7 0 0 1 3 7' },
  { href: '/chats', label: 'المحادثات', icon: 'M4 5h16v11H9l-5 4Z' },
  { href: '/visits', label: 'الزيارات', icon: 'M4 6h16v14H4ZM4 10h16M8 3v4m8-4v4' },
  { href: '/settings', label: 'الإعدادات', icon: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0-6v3m0 12v3M4 12H1m22 0h-3M6 6 4 4m16 16-2-2m0-12 2-2M4 20l2-2' },
];

export function Tabs() {
  const path = usePathname();
  return (
    <nav className="tabs" aria-label="الأقسام">
      {TABS.map((tab) => (
        <Link key={tab.href} href={tab.href} aria-current={path.startsWith(tab.href) ? 'page' : undefined}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={tab.icon} />
          </svg>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
