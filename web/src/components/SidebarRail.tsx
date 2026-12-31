import { Disc3, Home, Library, Music2, Radio, Search, Settings } from 'lucide-react';
import type { NavSection, PlayerDiagnostics } from '../spotify/types';

interface SidebarRailProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  diagnostics: PlayerDiagnostics | null;
  providerLabel: string;
  /** The speaker connection to watch, or false for sources that play on their own. */
  watchesSpeaker: boolean;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'sources', label: 'Sources', icon: Radio },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'now-playing', label: 'Playing', icon: Disc3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function SidebarRail({
  activeSection,
  onSelect,
  diagnostics,
  providerLabel,
  watchesSpeaker,
}: SidebarRailProps) {
  const statusClass = !watchesSpeaker
    ? 'ready'
    : diagnostics?.sdkReady
      ? 'ready'
      : diagnostics?.lastError
        ? 'error'
        : 'warn';

  return (
    <aside className="sidebar-rail" aria-label="Primary navigation">
      <div className="rail-brand">
        <div className="rail-logo" aria-hidden="true">
          <Music2 size={26} strokeWidth={2.4} />
        </div>
      </div>

      <nav className="rail-nav">
        {NAV_ITEMS.filter((item) => providerLabel || item.id === 'home' || item.id === 'sources').map(
          (item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                id={`nav-${item.id}`}
                type="button"
                data-focusable="true"
                data-focus-key={`nav-${item.id}`}
                className={`rail-item ${isActive ? 'active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
              >
                <Icon size={24} strokeWidth={isActive ? 2.4 : 2} />
                <span className="rail-label">{item.label}</span>
              </button>
            );
          },
        )}
      </nav>

      <div className="rail-status">
        {providerLabel && <span className={`status-dot ${statusClass}`} />}
        <span>{providerLabel}</span>
      </div>
    </aside>
  );
}
