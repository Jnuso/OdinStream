export default function NotificationBadge({ count, label }: { count: number; label: string }) {
  return count > 0 ? <span className="notification-badge" role="img" aria-label={label}>
    {count > 99 ? "99+" : count}
  </span> : null;
}
