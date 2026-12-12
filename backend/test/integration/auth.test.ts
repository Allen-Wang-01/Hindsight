process.env.ACCESS_TOKEN_SECRET = 'test-access-secret';
process.env.REFRESH_TOKEN_SECRET = 'test-refresh-secret';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { User } from '../../db/schema/users.js';

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }));

// In-memory fake of the user repository; reuses the real email normalization.
const store = new Map<string, User>();
let skipExistsCheckOnce = false;

vi.mock('../../repositories/userRepository.js', async () => {
    const actual = await vi.importActual<typeof import('../../repositories/userRepository.js')>(
        '../../repositories/userRepository.js',
    );
    const { normalizeEmail, UserConflictError } = actual;
    const all = () => [...store.values()];
    return {
        normalizeEmail,
        UserConflictError,
        findById: async (id: string) => store.get(id),
        findByEmail: async (email: string) => all().find(u => u.email === normalizeEmail(email)),
        existsByEmailOrUsername: async (email: string, username: string) => {
            if (skipExistsCheckOnce) {
                skipExistsCheckOnce = false;
                return false;
            }
            return all().some(u => u.email === normalizeEmail(email) || u.username === username.trim());
        },
        create: async (input: { username: string; email: string; passwordHash: string }) => {
            const email = normalizeEmail(input.email);
            const username = input.username.trim();
            if (all().some(u => u.email === email || u.username === username)) throw new UserConflictError();
            const user: User = {
                id: `user_${store.size + 1}`,
                username,
                email,
                passwordHash: input.passwordHash,
                refreshTokenHash: null,
                reflectedAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            };
            store.set(user.id, user);
            return user;
        },
        setRefreshTokenHash: async (id: string, hash: string) => {
            const user = store.get(id);
            if (user) user.refreshTokenHash = hash;
        },
        clearRefreshTokenByHash: async (hash: string) => {
            for (const user of store.values()) {
                if (user.refreshTokenHash === hash) user.refreshTokenHash = null;
            }
        },
    };
});

const { default: authRouter } = await import('../../routes/auth.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/auth', authRouter);

const PASSWORD = 'secret123';

function refreshCookieOf(res: request.Response): string {
    const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
    const cookie = raw?.find(c => c.startsWith('refreshToken='));
    if (!cookie) throw new Error('no refreshToken cookie');
    return cookie.split(';')[0]!;
}

const register = (body: Record<string, unknown>) => request(app).post('/auth/register').send(body);
const login = (email: string, password = PASSWORD) => request(app).post('/auth/login').send({ email, password });
const refresh = (cookie: string) => request(app).post('/auth/refresh').set('Cookie', cookie);

beforeEach(() => {
    store.clear();
    skipExistsCheckOnce = false;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-15T09:00:00Z'));
});

afterEach(() => {
    vi.useRealTimers();
});

describe('register', () => {
    it('stores the email lowercased and allows login with any casing', async () => {
        const res = await register({ username: ' alice ', email: '  Alice@Example.COM ', password: PASSWORD });
        expect(res.status).toBe(201);
        expect(res.body.user).toMatchObject({ username: 'alice', email: 'alice@example.com' });

        expect((await login('alice@example.com')).status).toBe(200);
        expect((await login('ALICE@EXAMPLE.COM')).status).toBe(200);
        expect((await login('alice@example.com', 'wrong-pass')).status).toBe(400);
    });

    it('rejects a duplicate email or username', async () => {
        await register({ username: 'alice', email: 'alice@example.com', password: PASSWORD });

        const dupEmail = await register({ username: 'bob', email: 'ALICE@example.com', password: PASSWORD });
        expect(dupEmail.status).toBe(400);
        expect(dupEmail.body.message).toBe('Username or email already exists');

        const dupName = await register({ username: 'alice', email: 'other@example.com', password: PASSWORD });
        expect(dupName.status).toBe(400);
    });

    it('returns 400 when the insert hits the unique constraint', async () => {
        await register({ username: 'alice', email: 'alice@example.com', password: PASSWORD });
        skipExistsCheckOnce = true;

        const res = await register({ username: 'alice', email: 'alice@example.com', password: PASSWORD });
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Username or email already exists');
    });

    it('validates the input', async () => {
        expect((await register({ username: 'a', email: 'a@example.com' })).status).toBe(400);
        expect((await register({ username: '   ', email: 'a@example.com', password: PASSWORD })).status).toBe(400);

        const badEmail = await register({ username: 'a', email: 'not-an-email', password: PASSWORD });
        expect(badEmail.status).toBe(400);
        expect(badEmail.body.message).toBe('Please provide a valid email');

        const shortPass = await register({ username: 'a', email: 'a@example.com', password: '12345' });
        expect(shortPass.status).toBe(400);
        expect(shortPass.body.message).toBe('Password must be at least 6 characters');
        expect(store.size).toBe(0);
    });
});

describe('refresh', () => {
    it('rotates the token and rejects the old one', async () => {
        const reg = await register({ username: 'alice', email: 'alice@example.com', password: PASSWORD });
        const oldCookie = refreshCookieOf(reg);

        // JWT iat has 1s resolution; move time so the new token differs.
        vi.setSystemTime(new Date('2026-01-15T09:00:05Z'));
        const first = await refresh(oldCookie);
        expect(first.status).toBe(200);
        expect(first.body.user).toMatchObject({ id: 'user_1', email: 'alice@example.com' });
        const newCookie = refreshCookieOf(first);
        expect(newCookie).not.toBe(oldCookie);

        expect((await refresh(oldCookie)).status).toBe(403);
        expect((await refresh(newCookie)).status).toBe(200);
    });

    it('returns 401 without a cookie', async () => {
        expect((await request(app).post('/auth/refresh')).status).toBe(401);
    });
});

describe('logout', () => {
    it('clears the stored hash so the token can no longer refresh', async () => {
        const reg = await register({ username: 'alice', email: 'alice@example.com', password: PASSWORD });
        const cookie = refreshCookieOf(reg);

        const res = await request(app).post('/auth/logout').set('Cookie', cookie);
        expect(res.status).toBe(200);
        expect(store.get('user_1')?.refreshTokenHash).toBeNull();
        expect((await refresh(cookie)).status).toBe(403);
    });
});
