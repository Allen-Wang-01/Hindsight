import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import * as userRepository from '../repositories/userRepository.js'
import { hashRefreshToken } from '../lib/refreshTokenHash.js'

export async function loginWithCredentials({ email, password }) {
    if (!email || !password) {
        throw new Error('MISSING_CREDENTIALS')
    }

    const user = await userRepository.findByEmail(email);
    if (!user) {
        throw new Error('INVALID_CREDENTIALS');
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash)
    if (!isMatch) {
        throw new Error('INVALID_CREDENTIALS')
    }

    const accessToken = jwt.sign(
        { userId: user.id, username: user.username },
        process.env.ACCESS_TOKEN_SECRET,
        { expiresIn: '15m' }
    )

    const refreshToken = jwt.sign(
        { userId: user.id },
        process.env.REFRESH_TOKEN_SECRET,
        { expiresIn: '7d' }
    )

    // persist hash, not raw token
    await userRepository.setRefreshTokenHash(user.id, hashRefreshToken(refreshToken))

    return {
        accessToken,
        refreshToken,
        user,
    }
}
