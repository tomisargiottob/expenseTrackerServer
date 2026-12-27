import { createHash, createHmac } from 'crypto'

// PKCE: sale de un dato firmado en `state` y de una clave del servidor, así no hay que guardarlo
export const getCodeVerifier = (channel, nonce) =>
    createHmac('sha256', process.env.JWT_SECRET_KEY).update(`${channel}:${nonce}`).digest('base64url')

export const getCodeChallenge = (channel, nonce) =>
    createHash('sha256').update(getCodeVerifier(channel, nonce)).digest('base64url')

// La respuesta de /oauth/token, como se guarda en la cuenta. Mercado Libre y Mercado Pago responden igual
export const parseTokens = (data) => ({
    accountId: String(data.user_id),
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + Number(data.expires_in) * 1000),
    refreshLockedUntil: null,
})
