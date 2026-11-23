import React, { useState, useEffect } from 'react'
import styles from '../styles/Register.module.scss'
import { useNavigate } from 'react-router-dom';
import { useAppDispatch } from '../redux/hooks';
import { login } from '../redux/slices/authSlice';
import { useAppSelector } from '../redux/hooks';
import toast from 'react-hot-toast';
import api from '../api/axios';
import LoadingScreen from './LoadingScreen';
import { useDemoLogin } from '../hooks/useDemoLogin';
import { getApiErrorMessage } from '../utils/apiErrorMessage';


const Register: React.FC = () => {
    const { isAuthenticated, isLoading } = useAppSelector((state) => state.auth);
    const [username, setUsername] = useState('')
    const [email, setEmail] = useState("")
    const [password, setPassword] = useState("")
    const [confirmPassword, setConfirmPassword] = useState("")
    const [errors, setErrors] = useState<{
        username?: string;
        email?: string;
        password?: string;
        confirmPassword?: string;
        server?: string;
    }>({})

    const dispatch = useAppDispatch()
    const navigate = useNavigate()

    useEffect(() => {
        if (!isLoading && isAuthenticated) {
            navigate('/home', { replace: true });
        }
    }, [isAuthenticated, navigate, isLoading,]);

    const validate = () => {
        const newErrors: typeof errors = {}

        if (!username) {
            newErrors.username = 'Please enter a username'
        } else if (username.length < 3) {
            newErrors.username = 'Username must be at least 3 characters'
        }

        if (!email.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
            newErrors.email = "Please enter the vaild email"
        }

        if (!password) {
            newErrors.password = "Please enter the password"
        } else if (password.length < 6) {
            newErrors.password = 'Password must be at least 6 characters'
        }

        if (password !== confirmPassword) {
            newErrors.confirmPassword = "Passwords do not match"
        }

        setErrors(newErrors)
        return Object.keys(newErrors).length === 0
    }


    const onSubmit = async (e: React.FormEvent) => {
        e.preventDefault()
        setErrors({})
        if (validate()) {
            try {
                const response = await api.post(`/auth/register`, {
                    username,
                    email,
                    password,
                })
                // registration successful and login automatically 
                const { user, accessToken } = response.data
                dispatch(login({ user, accessToken }))
                navigate('/home')
            } catch (error) {
                const errorMessage = getApiErrorMessage(error, 'Registration failed. Please try again.')
                setErrors({
                    server: errorMessage
                })
                toast.error(errorMessage)
            }
        }
    }

    const handleDemoLogin = useDemoLogin((message) => setErrors({ server: message }))

    if (isLoading) {
        return <LoadingScreen />;
    }

    if (!isAuthenticated) {

        return (
            <div className={styles.registerPage}>
                <div className={styles.registerCard}>
                    <a href="/" className={styles.backLink}>← Back to Landing Page</a>
                    <h2 className={styles.title}>Register</h2>
                    {errors.server && <div className={styles.error}>{errors.server}</div>}
                    <form onSubmit={onSubmit} className={styles.form}>
                        <div className={styles.formGroup}>
                            <input
                                type="text"
                                placeholder="Username"
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                className={styles.input}
                            />
                            {errors.username && <div className={styles.error}>{errors.username}</div>}
                        </div>

                        <div className={styles.formGroup}>
                            <input
                                type="email"
                                placeholder="Email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className={styles.input}
                            />
                            {errors.email && <div className={styles.error}>{errors.email}</div>}
                        </div>

                        <div className={styles.formGroup}>
                            <input
                                type="password"
                                value={password}
                                placeholder='Password'
                                onChange={(e) => setPassword(e.target.value)}
                                className={styles.input}
                            />
                            {errors.password && <div className={styles.error}>{errors.password}</div>}
                        </div>

                        <div className={styles.formGroup}>
                            <input
                                type="password"
                                placeholder="Confirm Password"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                className={styles.input}
                            />
                            {errors.confirmPassword && <div className={styles.error}>{errors.confirmPassword}</div>}
                        </div>

                        <button type="submit" className={styles.button}>
                            Register
                        </button>

                        <button
                            className={styles.demoLoginBtn}
                            onClick={handleDemoLogin}
                        >
                            Try Demo Account
                        </button>
                    </form>

                    <div className={styles.linkWrapper}>
                        Already have an account? <a href="/login" className={styles.link}>Login</a>
                    </div>
                </div>
            </div>
        )
    }
    return null
}

export default Register