import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/useAuth';
import { useUiStore } from '../../stores';
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, SearchIcon, UserIcon } from '../ui/Icons';
import styles from './TopBar.module.css';

export function TopBar() {
  const { currentUser, logout } = useAuth();
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const searchQuery = useUiStore((s) => s.searchQuery);
  const setSearchQuery = useUiStore((s) => s.setSearchQuery);

  const [menuOpen, setMenuOpen] = useState(false);
  const [quickInput, setQuickInput] = useState('');
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

  const initial = (currentUser?.username || currentUser?.email || 'A').slice(0, 1).toUpperCase();

  return (
    <header className={styles.topBar} aria-label="Workspace navigation">
      <div className={styles.navGroup}>
        <button
          type="button"
          className={styles.navBtn}
          aria-label="Go back"
          title="Back"
          onClick={() => window.history.back()}
        >
          <ChevronLeftIcon size={18} />
        </button>
        <button
          type="button"
          className={styles.navBtn}
          aria-label="Go forward"
          title="Forward"
          onClick={() => window.history.forward()}
        >
          <ChevronRightIcon size={18} />
        </button>
      </div>

      {route.page !== 'search' ? (
        <div className={styles.searchWrap}>
          <span className={styles.searchIcon} aria-hidden="true">
            <SearchIcon size={16} />
          </span>
          <input
            ref={searchRef}
            type="search"
            className={styles.searchInput}
            placeholder="What do you want to play?"
            aria-label="Quick search"
            value={quickInput}
            onFocus={() => navigate({ page: 'search', id: searchQuery || undefined })}
            onChange={(e) => {
              const q = e.target.value;
              setQuickInput(q);
              setSearchQuery(q);
              navigate({ page: 'search', id: q || undefined });
            }}
          />
          {quickInput && (
            <button
              type="button"
              className={styles.clearBtn}
              aria-label="Clear quick search"
              onClick={() => {
                setQuickInput('');
                setSearchQuery('');
              }}
            >
              <CloseIcon size={14} />
            </button>
          )}
        </div>
      ) : (
        <>
          <button
            type="button"
            className={styles.mobileBrandBtn}
            onClick={() => navigate({ page: 'home' })}
            aria-label="Auralis Home"
          >
            <span className={styles.avatar} aria-hidden="true">
              A
            </span>
            <span>Auralis</span>
          </button>
          <div style={{ flex: 1 }} />
        </>
      )}

      <div className={styles.profileWrap} ref={menuWrapRef}>
        <button
          type="button"
          className={styles.profileBtn}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="Account menu"
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span className={styles.avatar} aria-hidden="true">
            {currentUser ? initial : <UserIcon size={15} />}
          </span>
          <span className={styles.profileName}>{currentUser?.username ?? 'Account'}</span>
        </button>

        {menuOpen && (
          <div className={styles.menu} role="menu" aria-label="Account options">
            {currentUser && (
              <div className={styles.menuHeader}>
                <span className={styles.menuName}>{currentUser.username}</span>
                <span className={styles.menuEmail}>{currentUser.email}</span>
              </div>
            )}
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                setMenuOpen(false);
                navigate({ page: 'settings' });
              }}
            >
              Settings
            </button>
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                setMenuOpen(false);
                navigate({ page: 'advanced' });
              }}
            >
              Advanced Sound
            </button>
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                setMenuOpen(false);
                void logout();
              }}
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
