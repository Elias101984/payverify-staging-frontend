// frontend/src/contexts/AuthContext.tsx

import AppLoader from '../components/AppLoader';
import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
} from 'react';

import { jwtDecode } from 'jwt-decode';

import {
    loginUser,
    api, refreshAccess, setAccessToken,
    registerUser,
} from '../services/api';

interface DecodedToken {
    id: number;
    email: string;
    name?: string;
    role: string;
    exp: number;
}

interface User {
    id: number;
    email: string;
    name?: string;
    role: string;
}

interface RegisterData {
    name: string;
    email: string;
    password: string;

    cac_number: string;
    tin_number?: string;
    bvn?: string;

    account_number: string;
    bank_name: string;

    qr_code?: string;

    captchaToken: string;
}

interface Merchant {
    id: number;
    name: string;
    userId: number;

    account_number: string;
    bank_name: string;

    qr_code?: string;

    createdAt: string;
}

interface AuthContextProps {
    user: User | null;

    token: string | null;

    isAuthenticated: boolean;

    login: (
        email: string,
        password: string,
        captchaToken: string, otp?:string
    ) => Promise<void|"otp">;

    logout: () => void;

    register: (
        data: RegisterData
    ) => Promise<{
        merchant: Merchant;
    }>;

    setSession: (
        token: string,
        user: User
    ) => void;
}

interface AuthProviderProps {
    children: React.ReactNode;
}

const sessionMatches = (
    payload: DecodedToken,
    user: User
): boolean => Boolean(
    user &&
    Number.isSafeInteger(payload.id) &&
    payload.id > 0 &&
    Number.isFinite(payload.exp) &&
    payload.exp * 1000 > Date.now() &&
    payload.id === user.id &&
    payload.email &&
    payload.email === user.email &&
    payload.role &&
    payload.role === user.role
);

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ACTIVITY_KEY = 'pv:last-activity';
const activityEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

function lastActivity(): number {
    try {
        return Number(localStorage.getItem(ACTIVITY_KEY)) || 0;
    } catch {
        return 0;
    }
}

function recordActivity(timestamp: number) {
    try {
        localStorage.setItem(ACTIVITY_KEY, String(timestamp));
    } catch {
        // The open tab can still enforce inactivity in memory.
    }
}

const AuthContext =
    createContext<
        AuthContextProps | undefined
    >(undefined);

export const AuthProvider:
    React.FC<AuthProviderProps> = ({
        children,
    }) => {
        const [
            user,
            setUser,
        ] =
            useState<User | null>(
                null
            );

        const [
            token,
            setToken,
        ] =
            useState<
                string | null
            >(null);

        // ---------------------------------------------------------------------
        // Clear session
        // ---------------------------------------------------------------------

        const clearSession =
            useCallback(() => {
                setAccessToken(null);
                setToken(null);
                setUser(null);

                try {
                    localStorage.removeItem(
                        'token'
                    );

                    localStorage.removeItem(
                        'user'
                    );
                } catch {
                    // Ignore unavailable storage.
                }
            }, []);

        // ---------------------------------------------------------------------
        // Restore session
        // ---------------------------------------------------------------------

        const [restoring, setRestoring] = useState(true);
        useEffect(() => {
            const update = (event: Event) => {
                const data = (event as CustomEvent).detail;
                setToken(data.token);
                setUser(data.user);
            };
            window.addEventListener('pv:session', update);
            window.addEventListener('pv:session-ended', clearSession);
            localStorage.removeItem('token');
            localStorage.removeItem('user');
            const activity = lastActivity();
            if (activity && Date.now() - activity >= IDLE_TIMEOUT_MS) {
                setRestoring(false);
            } else {
                refreshAccess().catch(clearSession).finally(() => setRestoring(false));
            }
            return () => {
                window.removeEventListener('pv:session', update);
                window.removeEventListener('pv:session-ended', clearSession);
            };
        }, [clearSession]);

        // ---------------------------------------------------------------------
        // Save session
        // ---------------------------------------------------------------------

        const signedIn = Boolean(user);
        useEffect(() => {
            if (!signedIn) return;
            let latest = lastActivity() || Date.now();
            let expiring = false;
            recordActivity(latest);

            const checkIdle = () => {
                latest = Math.max(latest, lastActivity());
                if (expiring || Date.now() - latest < IDLE_TIMEOUT_MS) return;
                expiring = true;
                void api.post('/auth/logout').catch(() => undefined).finally(clearSession);
            };

            const onActivity = () => {
                checkIdle();
                if (!expiring) {
                    latest = Date.now();
                    recordActivity(latest);
                }
            };

            const timer = window.setInterval(checkIdle, 1000);
            for (const event of activityEvents) window.addEventListener(event, onActivity, { passive: true });
            window.addEventListener('focus', checkIdle);
            document.addEventListener('visibilitychange', checkIdle);
            return () => {
                window.clearInterval(timer);
                for (const event of activityEvents) window.removeEventListener(event, onActivity);
                window.removeEventListener('focus', checkIdle);
                document.removeEventListener('visibilitychange', checkIdle);
            };
        }, [signedIn, clearSession]);

        const setSession = (
            newToken: string,
            newUser: User
        ) => {
            try {
                const payload =
                    jwtDecode<
                        DecodedToken
                    >(
                        newToken
                    );
                if (!sessionMatches(payload, newUser)) {
                    clearSession();
                    throw new Error('Session identity mismatch.');
                }

                if (
                    payload.exp &&
                    Date.now() >=
                    payload.exp *
                    1000
                ) {
                    clearSession();
                    return;
                }
            } catch (error) {
                console.error(
                    '[Auth] Invalid token',
                    error
                );

                clearSession();
                return;
            }

            recordActivity(Date.now());
            setAccessToken(newToken);
            setToken(newToken);
            setUser(newUser);
        };

        // ---------------------------------------------------------------------
        // LOGIN
        // ---------------------------------------------------------------------

        const login = async (
            email: string,
            password: string,
            captchaToken: string, otp?:string
        ): Promise<void|"otp"> => {
            const normalizedEmail =
                email
                    .trim()
                    .toLowerCase();

            const response =
                await loginUser({
                    email:
                        normalizedEmail,

                    password,

                    captchaToken, otp,
                });
            if(response.data?.requiresLoginOtp)return "otp";

            const newToken =
                response
                    ?.data
                    ?.token;

            if (
                !newToken ||
                typeof newToken !==
                'string'
            ) {
                throw new Error(
                    'Authentication token was not returned by the server.'
                );
            }

            const payload =
                jwtDecode<
                    DecodedToken
                >(
                    newToken
                );

            if (
                !payload.id ||
                !payload.email ||
                !payload.role
            ) {
                throw new Error(
                    'Authentication token contains invalid user information.'
                );
            }

            const nextUser:
                User = {
                id:
                    payload.id,

                email:
                    payload.email,

                name:
                    payload.name,

                role:
                    payload.role,
            };

            setSession(
                newToken,
                nextUser
            );
        };

        // ---------------------------------------------------------------------
        // REGISTER
        // ---------------------------------------------------------------------

        const register = async (
            data: RegisterData
        ): Promise<{
            merchant: Merchant;
        }> => {
            const response =
                await registerUser({
                    ...data,

                    email:
                        data.email
                            .trim()
                            .toLowerCase(),
                });

            const newToken =
                response
                    ?.data
                    ?.token;

            const merchant =
                response
                    ?.data
                    ?.merchant;

            if (
                !newToken ||
                typeof newToken !==
                'string'
            ) {
                throw new Error(
                    'Authentication token was not returned by the server.'
                );
            }

            if (!merchant) {
                throw new Error(
                    'Merchant information was not returned by the server.'
                );
            }

            const payload =
                jwtDecode<
                    DecodedToken
                >(
                    newToken
                );

            if (
                !payload.id ||
                !payload.email ||
                !payload.role
            ) {
                throw new Error(
                    'Authentication token contains invalid user information.'
                );
            }

            const nextUser:
                User = {
                id:
                    payload.id,

                email:
                    payload.email,

                name:
                    payload.name,

                role:
                    payload.role,
            };

            setSession(
                newToken,
                nextUser
            );

            return {
                merchant,
            };
        };

        // ---------------------------------------------------------------------
        // LOGOUT
        // ---------------------------------------------------------------------

        const logout = async () => {
            try {
                await api.post('/auth/logout');
                clearSession();
                window.location.replace('/');
            } catch {
                window.alert('Logout could not be confirmed. Please retry.');
            }
        };

        if (restoring) return <AppLoader label="Restoring session..." />;

        const value:
            AuthContextProps = {
            user,

            token,

            isAuthenticated:
                Boolean(
                    token
                ),

            login,

            logout,

            register,

            setSession,
        };

        return (
            <AuthContext.Provider
                value={value}
            >
                {children}
            </AuthContext.Provider>
        );
    };

export const useAuth = () => {
    const context =
        useContext(
            AuthContext
        );

    if (!context) {
        throw new Error(
            'useAuth must be used within an AuthProvider'
        );
    }

    return context;
};