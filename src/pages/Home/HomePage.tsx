import { Link, useNavigate } from 'react-router-dom'
import api from '../../api/axios'
import { handleAuthExpired } from '../../utils/handleAuthExpired'
import styles from './HomePage.module.scss'

// Placeholder home page until the new home is built.
const HomePage = () => {
    const navigate = useNavigate()

    const handleLogout = async () => {
        try {
            await api.post('/auth/logout', {}, {
                headers: { 'X-Skip-Retry': 'true' }
            })
        } catch (err) {
            console.error('Logout failed:', err)
        } finally {
            handleAuthExpired()
            navigate('/login', { replace: true })
        }
    }

    return (
        <main className={styles.page}>
            <div className={styles.card}>
                <h1 className={styles.title}>The new home page is on its way</h1>
                <p className={styles.text}>In the meantime, you can try the agent demo.</p>
                <div className={styles.actions}>
                    <Link to="/agent" className={styles.primary}>Open agent demo</Link>
                    <button type="button" className={styles.secondary} onClick={handleLogout}>
                        Log out
                    </button>
                </div>
            </div>
        </main>
    )
}

export default HomePage
