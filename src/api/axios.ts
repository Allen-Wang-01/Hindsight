import axios from "axios";
import { store } from "../redux/store";
import { updateAccessToken } from "../redux/slices/authSlice";
import { handleAuthExpired } from "../utils/handleAuthExpired";

const api = axios.create({
    baseURL: import.meta.env.VITE_API_BASE_URL,
    withCredentials: true,
    headers: { 'Content-Type': 'application/json' },
})

let isRefreshing = false
let failedQueue: { resolve: (token: string) => void; reject: (error: unknown) => void }[] = []

const processQueue = (error: unknown, token: string | null = null) => {
    failedQueue.forEach((prom) => {
        if (token) prom.resolve(token)
        else prom.reject(error)
    })
    failedQueue = []
}

api.interceptors.request.use(
    (config) => {
        const { accessToken } = store.getState().auth
        if (accessToken) {
            config.headers.Authorization = `Bearer ${accessToken}`
        }
        return config
    },
    (error) => Promise.reject(error)
)

api.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error.config

        if (originalRequest.url?.includes('/auth/refresh')) {
            handleAuthExpired()
            return Promise.reject(error)
        }

        if (originalRequest.headers['X-Skip-Retry'] || originalRequest.url?.includes('/auth/logout')) {
            return Promise.reject(error);
        }

        if (error.response?.status === 401 && !originalRequest._retry) {
            if (isRefreshing) {
                return new Promise((resolve, reject) => {
                    failedQueue.push({ resolve, reject })
                }).then((token) => {
                    originalRequest.headers.Authorization = `Bearer ${token}`
                    return api(originalRequest)
                }).catch((err) => {
                    Promise.reject(err)
                })
            }
            originalRequest._retry = true
            isRefreshing = true

            try {
                const response = await axios.post('/api/auth/refresh')
                const { accessToken: newAccessToken } = response.data
                store.dispatch(updateAccessToken(newAccessToken))
                processQueue(null, newAccessToken)
                originalRequest.headers.Authorization = `Bearer ${newAccessToken}`
                return api(originalRequest)
            } catch (refreshError) {
                processQueue(refreshError, null)
                return Promise.reject(refreshError)
            } finally {
                isRefreshing = false
            }
        }
        return Promise.reject(error)
    }
)

export default api;