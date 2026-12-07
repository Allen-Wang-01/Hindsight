import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import api from '../../api/axios'
import { handleAuthExpired } from '../../utils/handleAuthExpired'
import ConversationList from './ConversationList'
import styles from './AppShell.module.scss'

const NAV = [
    { to: '/home', label: 'Home' },
    { to: '/goals', label: 'Goals' },
    { to: '/tracking', label: 'Tracking' },
    { to: '/memory', label: 'Memory' },
]

const MenuIcon = () => (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
)

const CloseIcon = () => (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
)

/** Sidebar layout for the signed-in pages. Below the breakpoint the sidebar is a drawer. */
const AppShell = () => {
    const [drawerOpen, setDrawerOpen] = useState(false)
    const location = useLocation()
    const navigate = useNavigate()

    // Close the drawer whenever the page changes.
    useEffect(() => {
        setDrawerOpen(false)
    }, [location.pathname])

    useEffect(() => {
        if (!drawerOpen) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setDrawerOpen(false)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [drawerOpen])

    const handleLogout = async () => {
        try {
            await api.post('/auth/logout', {}, { headers: { 'X-Skip-Retry': 'true' } })
        } catch (err) {
            console.error('Logout failed:', err)
        } finally {
            handleAuthExpired()
            navigate('/login', { replace: true })
        }
    }

    return (
        <div className={styles.shell}>
            <header className={styles.topbar}>
                <button
                    type="button"
                    className={styles.iconButton}
                    aria-label="Open menu"
                    aria-expanded={drawerOpen}
                    onClick={() => setDrawerOpen(true)}
                >
                    <MenuIcon />
                </button>
                <span className={styles.brand}>Hindsight</span>
            </header>

            {drawerOpen && <div className={styles.backdrop} onClick={() => setDrawerOpen(false)} />}

            <aside className={`${styles.sidebar} ${drawerOpen ? styles.open : ''}`}>
                <div className={styles.sidebarHeader}>
                    <span className={styles.brand}>Hindsight</span>
                    <button
                        type="button"
                        className={`${styles.iconButton} ${styles.closeButton}`}
                        aria-label="Close menu"
                        onClick={() => setDrawerOpen(false)}
                    >
                        <CloseIcon />
                    </button>
                </div>

                <button type="button" className={styles.newChat} onClick={() => navigate('/home')}>
                    + New chat
                </button>

                <nav className={styles.nav}>
                    {NAV.map((item) => (
                        <NavLink
                            key={item.to}
                            to={item.to}
                            className={({ isActive }) => (isActive ? `${styles.navItem} ${styles.active}` : styles.navItem)}
                        >
                            {item.label}
                        </NavLink>
                    ))}
                </nav>

                <ConversationList />

                <footer className={styles.sidebarFooter}>
                    {import.meta.env.DEV && (
                        <Link to="/agent" className={styles.footerLink}>
                            Agent demo
                        </Link>
                    )}
                    <button type="button" className={styles.footerLink} onClick={handleLogout}>
                        Log out
                    </button>
                </footer>
            </aside>

            <main className={styles.content}>
                <Outlet />
            </main>
        </div>
    )
}

export default AppShell
