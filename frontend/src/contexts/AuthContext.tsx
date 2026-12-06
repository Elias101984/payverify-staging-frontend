// frontend/src/contexts/AuthContext.tsx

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
        captchaToken: string
    ) => Promise<void>;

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
            refreshAccess().catch(clearSession).finally(() => setRestoring(false));
            return () => {
                window.removeEventListener('pv:session', update);
                window.removeEventListener('pv:session-ended', clearSession);
            };
        }, [clearSession]);

        // ---------------------------------------------------------------------
        // Save session
        // ---------------------------------------------------------------------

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
            captchaToken: string
        ): Promise<void> => {
            const normalizedEmail =
                email
                    .trim()
                    .toLowerCase();

            const response =
                await loginUser({
                    email:
                        normalizedEmail,

                    password,

                    captchaToken,
                });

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

        if (restoring) return <div>Restoring session...</div>;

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