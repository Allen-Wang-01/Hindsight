import { Routes, Route } from 'react-router-dom';
import { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '../redux/hooks';
import { Navigate } from 'react-router-dom';
import { login, setLoading } from '../redux/slices/authSlice';
import api from '../api/axios';
import Login from './Login';
import Register from './Register';
import ProtectedRoute from './ProtectedRoute';
import styles from '../styles/Main.module.scss'
import LandingPage from '../pages/Landing/LandingPage'
import HomePage from '../pages/Home/HomePage'
import AgentDemoPage from '../pages/AgentDemo/AgentDemoPage'
import ChatPage from '../pages/Chat/ChatPage'
import GoalsPage from '../pages/Goals/GoalsPage'
import GoalDetailPage from '../pages/Goals/GoalDetailPage'
import TrackingPage from '../pages/Tracking/TrackingPage'
import MemoryPage from '../pages/Memory/MemoryPage'
import AppShell from './AppShell/AppShell'



const AppContent = () => {
    const dispatch = useAppDispatch()
    const { isAuthenticated } = useAppSelector((state) => state.auth)

    useEffect(() => {
        let isMounted = true;

        const attemptRefresh = async () => {

            if (isAuthenticated) {
                if (isMounted) dispatch(setLoading(false))
                return;
            }

            try {
                const { data } = await api.post('/auth/refresh');
                if (isMounted) {
                    dispatch(login({ accessToken: data.accessToken, user: data.user }));
                }
            } catch (err) {
                // Refresh failed — user is not logged in.
                // Don't navigate here. ProtectedRoute will handle redirects
                // for protected pages; public pages (/, /login, /register) stay accessible.
                console.log('Refresh failed:', err);
            } finally {
                if (isMounted) {
                    dispatch(setLoading(false))
                }
            }
        };

        attemptRefresh();

        return () => {
            isMounted = false;
        };
    }, []);

    return (
        <div className={styles.appContainer}>
            <div className={styles.mainContent}>
                <Routes>
                    <Route path="/login" element={<Login />} />
                    <Route path="/register" element={<Register />} />
                    <Route path="/" element={<LandingPage />} />
                    <Route
                        element={
                            <ProtectedRoute>
                                <AppShell />
                            </ProtectedRoute>
                        }
                    >
                        <Route path="/home" element={<HomePage />} />
                        <Route path="/c/:sessionId" element={<ChatPage />} />
                        <Route path="/goals" element={<GoalsPage />} />
                        <Route path="/goals/:goalId" element={<GoalDetailPage />} />
                        <Route path="/tracking" element={<TrackingPage />} />
                        <Route path="/memory" element={<MemoryPage />} />
                    </Route>
                    <Route
                        path="/agent"
                        element={
                            <ProtectedRoute>
                                <AgentDemoPage />
                            </ProtectedRoute>
                        }
                    />
                    <Route path="*" element={<Navigate to="/home" replace />} />
                </Routes>
            </div>
        </div>
    );
}

export default AppContent;
